import { NEWS_ANALYSIS_SCHEMA, buildNewsAnalysisMessages } from '#src/ai-tasks';
import type { FeedSourceConfig, RadarConfig } from '#src/config';
import { sha256 } from '#src/dedupe';
import { decodeXmlBody, parseFeed } from '#src/feed-parser';
import { JobQueue } from '#src/queue';
import { SafeHttpClient, assertSafeHttpUrl } from '#src/safe-http';
import { enqueueFetchRunReport } from '#src/run-report';
import { StateStore } from '#src/state';
import type { SourceState } from '#src/state';
import type { QueueJob } from '#src/types';

export const RSS_FETCH_JOB_KIND = 'rss_atom_fetch';
export const RSS_AI_JOB_KIND = 'rss_atom_analyze';

export interface FeedSourceMetadata {
  adapter: 'RSS_ATOM';
  url: string;
  enabled: boolean;
  intervalMs: number;
  priority: number;
  requestTimeoutMs: number;
  maxItemsPerPoll: number;
  platform?: string;
  method?: 'RSS' | 'ATOM';
  keywords?: string[];
  managedBy?: 'LOCAL' | 'REMOTE';
  nextCheckAt?: string;
  lastCheckedAt?: string;
  lastOutcome?:
    | 'UPDATED'
    | 'NO_UPDATE'
    | 'NOT_MODIFIED'
    | 'ACCESS_RESTRICTED'
    | 'DISABLED'
    | 'FAILED';
  lastHttpStatus?: number;
  lastNewItemCount?: number;
  lastError?: string;
}

interface FeedCheckpoint {
  seen: string[];
  latestPublishedAt: string | null;
}

interface FeedFetchPayload {
  sourceKey: string;
}

export interface FeedFetchResult {
  outcome: NonNullable<FeedSourceMetadata['lastOutcome']>;
  sourceKey: string;
  httpStatus: number;
  parsedItems: number;
  newItems: number;
}

type ClientFactory = (source: FeedSourceMetadata) => SafeHttpClient;

function parseCheckpoint(value: string | null): FeedCheckpoint {
  if (!value) return { seen: [], latestPublishedAt: null };
  try {
    const parsed = JSON.parse(value) as Partial<FeedCheckpoint>;
    return {
      seen: Array.isArray(parsed.seen)
        ? parsed.seen.filter((item): item is string => typeof item === 'string').slice(0, 500)
        : [],
      latestPublishedAt:
        typeof parsed.latestPublishedAt === 'string' ? parsed.latestPublishedAt : null,
    };
  } catch {
    return { seen: [], latestPublishedAt: null };
  }
}

function itemFingerprint(item: {
  sourceKey: string;
  url: string | null;
  externalId: string | null;
  title: string;
  publishedAt: string | null;
}): string {
  return sha256(
    item.url ??
      `${item.sourceKey}\n${item.externalId ?? ''}\n${item.title}\n${item.publishedAt ?? ''}`,
  );
}

function newestTimestamp(values: Array<string | null>): string | null {
  const timestamps = values
    .filter((value): value is string => value !== null)
    .map((value) => Date.parse(value))
    .filter(Number.isFinite);
  return timestamps.length === 0 ? null : new Date(Math.max(...timestamps)).toISOString();
}

function isInsideLookback(
  item: { publishedAt: string | null; updatedAt: string | null },
  now: Date,
  lookbackDays: number,
): boolean {
  const timestamp = item.publishedAt ?? item.updatedAt;
  if (!timestamp) return true;
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return true;
  return parsed >= now.getTime() - lookbackDays * 24 * 60 * 60 * 1000;
}

function metadataFromConfig(
  source: FeedSourceConfig,
  existing?: FeedSourceMetadata,
): FeedSourceMetadata {
  return {
    ...existing,
    adapter: 'RSS_ATOM',
    url: assertSafeHttpUrl(source.url).toString(),
    enabled: source.enabled,
    intervalMs: source.intervalMs,
    priority: source.priority ?? 0,
    requestTimeoutMs: source.requestTimeoutMs ?? 30_000,
    maxItemsPerPoll: source.maxItemsPerPoll ?? 50,
    platform: source.platform,
    method: source.method ?? 'RSS',
    keywords: source.keywords,
    managedBy: source.managedBy ?? 'LOCAL',
  };
}

function isFeedMetadata(value: unknown): value is FeedSourceMetadata {
  if (!value || typeof value !== 'object') return false;
  const metadata = value as Partial<FeedSourceMetadata>;
  return (
    metadata.adapter === 'RSS_ATOM' &&
    typeof metadata.url === 'string' &&
    typeof metadata.enabled === 'boolean' &&
    Number.isInteger(metadata.intervalMs) &&
    Number(metadata.intervalMs) > 0 &&
    Number.isInteger(metadata.requestTimeoutMs) &&
    Number(metadata.requestTimeoutMs) > 0 &&
    Number.isInteger(metadata.maxItemsPerPoll) &&
    Number(metadata.maxItemsPerPoll) > 0
  );
}

export class RssAtomAdapter {
  private readonly config: RadarConfig['feeds'];
  private readonly queue: JobQueue;
  private readonly state: StateStore;
  private readonly clientFactory: ClientFactory;
  private remoteKeys: Set<string>;
  private scheduler: NodeJS.Timeout | null = null;

  constructor(
    config: RadarConfig['feeds'],
    queue: JobQueue,
    state: StateStore,
    clientFactory?: ClientFactory,
  ) {
    this.config = config;
    this.queue = queue;
    this.state = state;
    this.remoteKeys = new Set(
      config.sources.filter((source) => source.managedBy === 'REMOTE').map((source) => source.key),
    );
    this.clientFactory =
      clientFactory ??
      ((source) =>
        new SafeHttpClient({
          maxRedirects: config.maxRedirects,
          maxResponseBytes: config.maxResponseBytes,
          timeoutMs: source.requestTimeoutMs,
          userAgent: config.userAgent,
        }));
  }

  syncConfiguredSources(): void {
    for (const source of this.config.sources) {
      const existing = this.state.getSource<FeedSourceMetadata>(source.key);
      const existingMetadata =
        existing && isFeedMetadata(existing.metadata) ? existing.metadata : undefined;
      const metadata = metadataFromConfig(source, existingMetadata);
      const sameUrl = existingMetadata?.url === metadata.url;
      const status = !metadata.enabled
        ? 'DISABLED'
        : !sameUrl || existing?.status === 'DISABLED'
          ? 'ACTIVE'
          : (existing?.status ?? 'ACTIVE');
      this.state.upsertSource({
        sourceKey: source.key,
        sourceName: source.name,
        status,
        checkpoint: existing?.checkpoint ?? undefined,
        etag: existing?.etag ?? undefined,
        lastModified: existing?.lastModified ?? undefined,
        metadata,
      });
      if (existing && !sameUrl) {
        this.state.updateSource({
          sourceKey: source.key,
          status,
          checkpoint: null,
          etag: null,
          lastModified: null,
          metadata,
        });
      }
    }
  }

  private disableRemovedRemoteSources(configuredKeys: Set<string>): void {
    for (const source of this.feedSources()) {
      if (
        source.metadata.managedBy !== 'REMOTE' ||
        this.remoteKeys.has(source.sourceKey) ||
        configuredKeys.has(source.sourceKey)
      ) {
        continue;
      }
      this.state.updateSource({
        sourceKey: source.sourceKey,
        status: 'DISABLED',
        metadata: { ...source.metadata, enabled: false, nextCheckAt: undefined },
      });
    }
  }

  replaceConfiguredSources(sources: FeedSourceConfig[], remoteKeys: Set<string>): void {
    this.config.sources = sources;
    this.remoteKeys = new Set(remoteKeys);
    this.syncConfiguredSources();
    this.disableRemovedRemoteSources(new Set(sources.map((source) => source.key)));
  }

  async start(): Promise<void> {
    this.syncConfiguredSources();
    this.scheduleDue();
    this.scheduler = setInterval(() => {
      try {
        this.scheduleDue();
      } catch (error) {
        console.error(
          JSON.stringify({
            event: 'feed_scheduler_failed',
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }, this.config.schedulerIntervalMs);
    this.scheduler.unref();
  }

  stop(): void {
    if (this.scheduler) clearInterval(this.scheduler);
    this.scheduler = null;
  }

  scheduleDue(now = new Date()): number {
    let scheduled = 0;
    for (const source of this.feedSources()) {
      const metadata = source.metadata;
      if (!metadata.enabled) continue;
      if (metadata.nextCheckAt && Date.parse(metadata.nextCheckAt) > now.getTime()) continue;
      if (this.queue.hasActive('fetch_job', RSS_FETCH_JOB_KIND, source.sourceKey)) continue;
      const scheduledAt = now.toISOString();
      const result = this.queue.enqueueIfAbsent<FeedFetchPayload>(
        'fetch_job',
        {
          kind: RSS_FETCH_JOB_KIND,
          sourceKey: source.sourceKey,
          dedupeKey: `rss-fetch:${source.sourceKey}:${scheduledAt}`,
          payload: { sourceKey: source.sourceKey },
          priority: metadata.priority,
          maxAttempts: 3,
        },
        now,
      );
      if (!result.inserted) continue;
      this.state.updateSource({
        sourceKey: source.sourceKey,
        metadata: {
          ...metadata,
          nextCheckAt: new Date(now.getTime() + metadata.intervalMs).toISOString(),
        },
        now,
      });
      scheduled += 1;
    }
    return scheduled;
  }

  async process(job: QueueJob, now = new Date()): Promise<FeedFetchResult> {
    if (job.kind !== RSS_FETCH_JOB_KIND) throw new Error(`Unsupported fetch job kind: ${job.kind}`);
    const payload = job.payload as Partial<FeedFetchPayload>;
    if (!payload.sourceKey || payload.sourceKey !== job.sourceKey) {
      throw new Error('RSS fetch job source key is invalid');
    }
    const source = this.state.getSource<FeedSourceMetadata>(payload.sourceKey);
    if (!source || !isFeedMetadata(source.metadata)) {
      throw new Error(`RSS source is missing or invalid: ${payload.sourceKey}`);
    }
    if (!source.metadata.enabled) {
      this.state.updateSource({
        sourceKey: source.sourceKey,
        status: 'DISABLED',
        metadata: {
          ...source.metadata,
          lastCheckedAt: now.toISOString(),
          lastOutcome: 'DISABLED',
          lastNewItemCount: 0,
        },
        now,
      });
      const result: FeedFetchResult = {
        outcome: 'DISABLED',
        sourceKey: source.sourceKey,
        httpStatus: 0,
        parsedItems: 0,
        newItems: 0,
      };
      return result;
    }

    try {
      const response = await this.clientFactory(source.metadata).get(source.metadata.url, {
        etag: source.etag,
        lastModified: source.lastModified,
      });
      if (response.status === 304) {
        const result = this.recordNoUpdate(source, 'NOT_MODIFIED', response.status, now);
        enqueueFetchRunReport(this.queue, {
          job,
          sourceKey: source.sourceKey,
          sourceName: source.sourceName,
          outcome: 'SUCCESS',
          discoveredCount: 0,
          duplicateCount: 0,
          failedCount: 0,
          checkpoint: source.checkpoint,
          finishedAt: now,
        });
        return result;
      }
      if (response.status === 204) {
        const result = this.recordNoUpdate(source, 'NO_UPDATE', response.status, now);
        enqueueFetchRunReport(this.queue, {
          job,
          sourceKey: source.sourceKey,
          sourceName: source.sourceName,
          outcome: 'SUCCESS',
          discoveredCount: 0,
          duplicateCount: 0,
          failedCount: 0,
          checkpoint: source.checkpoint,
          finishedAt: now,
        });
        return result;
      }
      if ([401, 403, 407, 451].includes(response.status)) {
        const reason = 'Feed access is restricted';
        const result = this.recordRestricted(source, response.status, reason, now);
        enqueueFetchRunReport(this.queue, {
          job,
          sourceKey: source.sourceKey,
          sourceName: source.sourceName,
          outcome: 'INACCESSIBLE',
          discoveredCount: 0,
          duplicateCount: 0,
          failedCount: 1,
          checkpoint: source.checkpoint,
          error: reason,
          finishedAt: now,
        });
        return result;
      }
      if (response.status !== 200) throw new Error(`Feed request returned HTTP ${response.status}`);

      const contentType = response.headers['content-type']?.toLowerCase() ?? '';
      if (contentType.includes('text/html')) {
        const reason = 'Feed endpoint returned HTML instead of RSS/Atom';
        const result = this.recordRestricted(source, response.status, reason, now);
        enqueueFetchRunReport(this.queue, {
          job,
          sourceKey: source.sourceKey,
          sourceName: source.sourceName,
          outcome: 'INACCESSIBLE',
          discoveredCount: 0,
          duplicateCount: 0,
          failedCount: 1,
          checkpoint: source.checkpoint,
          error: reason,
          finishedAt: now,
        });
        return result;
      }

      const parsed = parseFeed(decodeXmlBody(response.body), {
        sourceKey: source.sourceKey,
        sourceName: source.sourceName,
        feedUrl: source.metadata.url,
      });
      const checkpoint = parseCheckpoint(source.checkpoint);
      const seen = new Set(checkpoint.seen);
      let newItems = 0;
      let duplicateItems = 0;
      let failedItems = 0;
      const fingerprints: string[] = [];
      for (const item of parsed.items.slice(0, source.metadata.maxItemsPerPoll)) {
        const fingerprint = itemFingerprint(item);
        fingerprints.push(fingerprint);
        if (seen.has(fingerprint)) {
          duplicateItems += 1;
          continue;
        }
        if (!isInsideLookback(item, now, this.config.lookbackDays)) continue;
        if (!item.url) {
          failedItems += 1;
          continue;
        }
        const result = this.queue.enqueueIfAbsent(
          'ai_job',
          {
            kind: RSS_AI_JOB_KIND,
            sourceKey: source.sourceKey,
            dedupeKey: `rss-ai:${fingerprint}`,
            priority: source.metadata.priority,
            payload: {
              messages: buildNewsAnalysisMessages({
                sourceName: item.sourceName,
                sourceUrl: item.url ?? item.feedUrl,
                originalTitle: item.title,
                publishedAt: item.publishedAt ?? undefined,
                rawText: item.summary || item.title,
              }),
              schema: NEWS_ANALYSIS_SCHEMA,
              allowFallback: true,
              candidateFingerprint: fingerprint,
              collectedAt: now.toISOString(),
              ingestionCandidate: item,
            },
          },
          now,
        );
        if (result.inserted) newItems += 1;
      }

      const nextCheckpoint: FeedCheckpoint = {
        seen: [...new Set([...fingerprints, ...checkpoint.seen])].slice(0, 500),
        latestPublishedAt:
          newestTimestamp(parsed.items.map((item) => item.publishedAt ?? item.updatedAt)) ??
          checkpoint.latestPublishedAt,
      };
      const outcome = newItems > 0 ? 'UPDATED' : 'NO_UPDATE';
      this.state.updateSource({
        sourceKey: source.sourceKey,
        status: 'ACTIVE',
        checkpoint: JSON.stringify(nextCheckpoint),
        etag: response.headers.etag ?? null,
        lastModified: response.headers['last-modified'] ?? null,
        outcome: 'SUCCESS',
        metadata: {
          ...source.metadata,
          lastCheckedAt: now.toISOString(),
          lastOutcome: outcome,
          lastHttpStatus: response.status,
          lastNewItemCount: newItems,
          lastError: undefined,
        },
        now,
      });
      enqueueFetchRunReport(this.queue, {
        job,
        sourceKey: source.sourceKey,
        sourceName: source.sourceName,
        outcome: 'SUCCESS',
        discoveredCount: parsed.items.length,
        duplicateCount: duplicateItems,
        failedCount: failedItems,
        checkpoint: JSON.stringify(nextCheckpoint),
        finishedAt: now,
      });
      return {
        outcome,
        sourceKey: source.sourceKey,
        httpStatus: response.status,
        parsedItems: parsed.items.length,
        newItems,
      };
    } catch (error) {
      this.state.updateSource({
        sourceKey: source.sourceKey,
        status: 'FAILED',
        outcome: 'FAILURE',
        metadata: {
          ...source.metadata,
          lastCheckedAt: now.toISOString(),
          lastOutcome: 'FAILED',
          lastError: error instanceof Error ? error.message : String(error),
        },
        now,
      });
      enqueueFetchRunReport(this.queue, {
        job,
        sourceKey: source.sourceKey,
        sourceName: source.sourceName,
        outcome: 'FAILED',
        discoveredCount: 0,
        duplicateCount: 0,
        failedCount: 1,
        checkpoint: source.checkpoint,
        error,
        finishedAt: now,
      });
      throw error;
    }
  }

  private feedSources(): Array<SourceState<FeedSourceMetadata>> {
    return this.state
      .listSources<FeedSourceMetadata>()
      .filter((source) => isFeedMetadata(source.metadata));
  }

  private recordNoUpdate(
    source: SourceState<FeedSourceMetadata>,
    outcome: 'NO_UPDATE' | 'NOT_MODIFIED',
    status: number,
    now: Date,
  ): FeedFetchResult {
    this.state.updateSource({
      sourceKey: source.sourceKey,
      status: 'ACTIVE',
      outcome: 'SUCCESS',
      metadata: {
        ...source.metadata,
        lastCheckedAt: now.toISOString(),
        lastOutcome: outcome,
        lastHttpStatus: status,
        lastNewItemCount: 0,
        lastError: undefined,
      },
      now,
    });
    return {
      outcome,
      sourceKey: source.sourceKey,
      httpStatus: status,
      parsedItems: 0,
      newItems: 0,
    };
  }

  private recordRestricted(
    source: SourceState<FeedSourceMetadata>,
    status: number,
    reason: string,
    now: Date,
  ): FeedFetchResult {
    this.state.updateSource({
      sourceKey: source.sourceKey,
      status: 'ACCESS_RESTRICTED',
      outcome: 'FAILURE',
      metadata: {
        ...source.metadata,
        lastCheckedAt: now.toISOString(),
        lastOutcome: 'ACCESS_RESTRICTED',
        lastHttpStatus: status,
        lastNewItemCount: 0,
        lastError: reason,
      },
      now,
    });
    return {
      outcome: 'ACCESS_RESTRICTED',
      sourceKey: source.sourceKey,
      httpStatus: status,
      parsedItems: 0,
      newItems: 0,
    };
  }
}
