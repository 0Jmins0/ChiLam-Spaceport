import { NEWS_ANALYSIS_SCHEMA } from '#src/ai-tasks';
import { normalizeUrl, sha256 } from '#src/dedupe';
import type { JsonSchema } from '#src/json-schema';
import type { OllamaMessage, OllamaProvider, StructuredInferenceResult } from '#src/ollama';
import { JobQueue } from '#src/queue';
import { RSS_AI_JOB_KIND } from '#src/rss-atom';
import { assertSafeHttpUrl } from '#src/safe-http';
import type { NormalizedFeedItem, NormalizedFeedMedia, QueueJob } from '#src/types';

export const RSS_OUTBOX_JOB_KIND = 'rss_ingestion_v1_submit';
export const MISSING_SOURCE_DATE_UNCERTAINTY =
  'Original publication date is missing and requires manual verification.';
export const FEED_MEDIA_RIGHTS_NOTE = '仅从公开 Feed 元数据发现，未验证授权';

interface NewsAnalysisResult {
  relevant: boolean;
  suggestedTitle: string;
  simplifiedChineseSummary: string;
  category: string;
  targetType: 'NEWS_ARTICLE' | 'SOCIAL_POST' | 'INTERVIEW';
  priority: 'S' | 'A' | 'B' | 'C';
  tags: string[];
  exclusiveCandidate: boolean;
  exclusiveEvidence?: string;
  uncertainties: string[];
}

interface RssAiJobPayload {
  messages: OllamaMessage[];
  schema: JsonSchema;
  model?: string;
  allowFallback?: boolean;
  temperature?: number;
  candidateFingerprint?: string;
  collectedAt?: string;
  ingestionCandidate: NormalizedFeedItem;
}

interface StructuredProvider {
  runStructured<T>(request: {
    messages: OllamaMessage[];
    schema: JsonSchema;
    model?: string;
    allowFallback?: boolean;
    temperature?: number;
  }): Promise<StructuredInferenceResult<T>>;
}

type Clock = () => Date;

function trimTo(value: string, length: number): string {
  return value.trim().slice(0, length);
}

function uniqueStrings(values: string[], maxItems: number, maxLength: number): string[] {
  const output: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = trimTo(value, maxLength);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    output.push(normalized);
    if (output.length >= maxItems) break;
  }
  return output;
}

function stableFingerprint(candidate: NormalizedFeedItem): string {
  return sha256(
    candidate.url ??
      `${candidate.sourceKey}\n${candidate.externalId ?? ''}\n${candidate.title}\n${candidate.publishedAt ?? candidate.updatedAt ?? ''}`,
  );
}

function acceptedFingerprint(value: unknown, candidate: NormalizedFeedItem): string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)
    ? value.toLowerCase()
    : stableFingerprint(candidate);
}

function optionalSourceText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = trimTo(value, maxLength);
  return normalized || undefined;
}

function acceptedMedia(value: unknown): NormalizedFeedMedia[] {
  if (!Array.isArray(value)) return [];
  const output: NormalizedFeedMedia[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<NormalizedFeedMedia>;
    if (!candidate.url || !['IMAGE', 'VIDEO', 'AUDIO', 'FILE'].includes(candidate.type ?? '')) {
      continue;
    }
    try {
      const url = normalizeUrl(assertSafeHttpUrl(candidate.url).toString());
      if (seen.has(url)) continue;
      seen.add(url);
      const mimeType = optionalSourceText(candidate.mimeType, 100);
      output.push({
        url,
        type: candidate.type as NormalizedFeedMedia['type'],
        ...(mimeType ? { mimeType } : {}),
      });
      if (output.length >= 20) break;
    } catch {
      continue;
    }
  }
  return output;
}

function requireCandidate(value: unknown): NormalizedFeedItem & { url: string } {
  if (!value || typeof value !== 'object') throw new Error('RSS AI candidate is missing');
  const candidate = value as Partial<NormalizedFeedItem>;
  if (!candidate.sourceKey || !candidate.sourceName || !candidate.title || !candidate.feedUrl) {
    throw new Error('RSS AI candidate metadata is incomplete');
  }
  if (!candidate.url) throw new Error('RSS AI candidate URL is missing; ingestion was not queued');
  const url = assertSafeHttpUrl(candidate.url).toString();
  return { ...candidate, url, media: acceptedMedia(candidate.media) } as NormalizedFeedItem & {
    url: string;
  };
}

export class RssAiOrchestrator {
  private readonly ollama: StructuredProvider;
  private readonly queue: JobQueue;
  private readonly clock: Clock;

  constructor(
    ollama: Pick<OllamaProvider, 'runStructured'>,
    queue: JobQueue,
    clock: Clock = () => new Date(),
  ) {
    this.ollama = ollama;
    this.queue = queue;
    this.clock = clock;
  }

  async process(job: QueueJob): Promise<unknown> {
    if (job.kind !== RSS_AI_JOB_KIND) throw new Error(`Unsupported RSS AI job kind: ${job.kind}`);
    const payload = job.payload as Partial<RssAiJobPayload>;
    if (!Array.isArray(payload.messages)) {
      throw new Error('RSS AI job inference payload is incomplete');
    }
    const candidate = requireCandidate(payload.ingestionCandidate);
    if (!job.sourceKey || job.sourceKey !== candidate.sourceKey) {
      throw new Error('RSS AI job source key does not match its candidate');
    }

    const result = await this.ollama.runStructured<NewsAnalysisResult>({
      messages: payload.messages,
      schema: NEWS_ANALYSIS_SCHEMA,
      model: payload.model,
      allowFallback: payload.allowFallback,
      temperature: payload.temperature,
    });
    if (!result.data.relevant) {
      return { relevant: false, model: result.model, outboxQueued: false };
    }

    const processedAt = this.clock().toISOString();
    const collectedAt = payload.collectedAt ?? job.createdAt;
    const fingerprint = acceptedFingerprint(payload.candidateFingerprint, candidate);
    const stableId = fingerprint.slice(0, 64);
    const clientRunId = `rss-run-${stableId}`;
    const clientDraftId = `rss-draft-${stableId}`;
    const idempotencyKey = `rss-ingest-v1:${stableId}`;
    const dedupeKey = `rss-outbox:${stableId}`;
    const sourceTimestamp = candidate.publishedAt ?? candidate.updatedAt ?? undefined;
    const uncertainties = uniqueStrings(
      [...(sourceTimestamp ? [] : [MISSING_SOURCE_DATE_UNCERTAINTY]), ...result.data.uncertainties],
      20,
      1000,
    );
    const tags = uniqueStrings(result.data.tags, 20, 50);
    const originalUrl = assertSafeHttpUrl(candidate.url).toString();
    const rawText = optionalSourceText(candidate.summary, 100_000);
    const aiTitle = trimTo(result.data.suggestedTitle, 500);
    const aiSummary = trimTo(result.data.simplifiedChineseSummary, 5000);
    const aiCategory = trimTo(result.data.category, 120);
    const exclusiveEvidence = optionalSourceText(result.data.exclusiveEvidence, 2000);
    const assets = candidate.media.slice(0, 20).map((media, index) => ({
      clientAssetId: `rss-asset-${sha256(`${clientDraftId}\n${media.url}`)}`,
      clientDraftId,
      type: media.type,
      sourceUrl: media.url,
      originalPageUrl: originalUrl,
      discoveredAt: collectedAt,
      ...(media.mimeType ? { mimeType: trimTo(media.mimeType, 100) } : {}),
      rightsStatus: 'UNKNOWN' as const,
      rightsNote: FEED_MEDIA_RIGHTS_NOTE,
      sortOrder: index,
    }));
    const assetIds = assets.map((asset) => asset.clientAssetId);
    const submission = {
      schemaVersion: '1.0',
      submittedAt: processedAt,
      run: {
        clientRunId,
        sourceKey: candidate.sourceKey,
        sourceName: trimTo(candidate.sourceName, 200),
        collectorVersion: 'news-radar/0.1.0',
        mode: 'RSS',
        startedAt: collectedAt,
        finishedAt: processedAt,
        outcome: 'SUCCESS',
        discoveredCount: 1,
        duplicateCount: 0,
        failedCount: 0,
        checkpoint: stableId,
      },
      drafts: [
        {
          clientDraftId,
          ...(candidate.externalId ? { externalContentId: trimTo(candidate.externalId, 300) } : {}),
          sourceName: trimTo(candidate.sourceName, 200),
          sourcePlatform: 'RSS',
          originalTitle: trimTo(candidate.title, 500),
          originalUrl,
          canonicalUrl: originalUrl,
          ...(sourceTimestamp ? { originalPublishedAt: sourceTimestamp } : {}),
          collectedAt,
          ...(rawText ? { rawText } : {}),
          aiTitle,
          aiSummary,
          aiCategory,
          aiModel: trimTo(result.model, 120),
          aiProcessedAt: processedAt,
          targetType: result.data.targetType,
          priority: result.data.priority,
          exclusiveCandidate: result.data.exclusiveCandidate,
          ...(exclusiveEvidence ? { exclusiveEvidence } : {}),
          tags,
          ...(assetIds.length > 0 ? { assetIds } : {}),
          uncertainties,
        },
      ],
      assets,
    };
    const outbox = this.queue.enqueueIfAbsent(
      'outbox',
      {
        kind: RSS_OUTBOX_JOB_KIND,
        sourceKey: candidate.sourceKey,
        dedupeKey,
        priority: job.priority,
        payload: { submission, idempotencyKey },
        maxAttempts: 5,
      },
      this.clock(),
    );
    return {
      relevant: true,
      model: result.model,
      outboxQueued: outbox.inserted,
      outboxId: outbox.id,
      clientRunId,
      clientDraftId,
    };
  }
}
