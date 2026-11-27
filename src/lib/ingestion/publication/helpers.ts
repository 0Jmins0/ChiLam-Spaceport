import { createHash } from 'node:crypto';

import { PublicationValidationError } from './errors';
import {
  PUBLICATION_TARGETS,
  type PublicationTarget,
  type PublishableAsset,
  type PublishableAssetInput,
  type RelationSuggestion,
  type ResolvedDraftFields,
} from './types';

const ALLOWED_RELATION_TYPES = new Set([
  'about',
  'sighting_of',
  'promotion_of',
  'stage_of',
  'related',
]);

export const ALLOWED_RELATION_TARGETS = new Set([
  'social_post',
  'news_article',
  'sighting',
  'production',
  'performance',
  'endorsement',
  'interview',
  'livestream',
  'album',
  'magazine',
]);

type DraftFieldInput = {
  originalTitle: string;
  originalContent: string | null;
  originalSourceName: string;
  originalUrl: string | null;
  originalPublishedAt: Date | null;
  collectedAt: Date;
  aiTitle: string | null;
  aiSummary: string | null;
  aiContent: string | null;
  aiTags: string[];
  editorTitle: string | null;
  editorSummary: string | null;
  editorContent: string | null;
  editorSourceName: string | null;
  editorOriginalUrl: string | null;
  editorPublishedAt: Date | null;
  editorTags: string[];
};

function shortHash(value: string, length = 10): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length);
}

function cleanText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim();
  return cleaned || null;
}

export function createPublicationKey(draftId: string, targetType: PublicationTarget): string {
  if (!draftId.trim()) throw new PublicationValidationError('draftId is required');
  if (!Object.values(PUBLICATION_TARGETS).includes(targetType)) {
    throw new PublicationValidationError('Unsupported publication target');
  }
  return `draft:${draftId.trim()}:${targetType.toLowerCase()}`;
}

export function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 72)
    .replace(/-+$/g, '');
}

export function buildStableSlug(input: {
  title: string;
  draftId: string;
  targetType: PublicationTarget;
  publishedAt: Date;
  existingSlugs?: Iterable<string>;
}): string {
  const titleSlug = slugify(input.title);
  const date = input.publishedAt.toISOString().slice(0, 10).replaceAll('-', '');
  const targetPrefix = input.targetType === PUBLICATION_TARGETS.INTERVIEW ? 'interview' : 'news';
  const base = titleSlug || `${targetPrefix}-${date}`;
  const stableBase = `${base.slice(0, 80)}-${shortHash(input.draftId, 8)}`;
  const existing = new Set(input.existingSlugs ?? []);
  if (!existing.has(stableBase)) return stableBase;

  for (let suffix = 2; suffix <= 100; suffix += 1) {
    const candidate = `${stableBase}-${suffix}`;
    if (!existing.has(candidate)) return candidate;
  }
  throw new PublicationValidationError('Unable to allocate a unique slug');
}

export function buildTagSlug(name: string): string {
  const normalized = name.trim();
  if (!normalized) throw new PublicationValidationError('Tag name cannot be empty');
  const base = slugify(normalized) || 'tag';
  return `${base.slice(0, 80)}-${shortHash(normalized.toLowerCase(), 8)}`;
}

export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const tag of tags) {
    const value = tag.trim().replace(/\s+/g, ' ');
    const key = value.toLocaleLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    normalized.push(value.slice(0, 50));
    if (normalized.length === 20) break;
  }
  return normalized;
}

export function resolveDraftFields(draft: DraftFieldInput): ResolvedDraftFields {
  const title =
    cleanText(draft.editorTitle) ?? cleanText(draft.aiTitle) ?? cleanText(draft.originalTitle);
  if (!title) throw new PublicationValidationError('A publishable title is required');

  return {
    title,
    summary: cleanText(draft.editorSummary) ?? cleanText(draft.aiSummary),
    content:
      cleanText(draft.editorContent) ??
      cleanText(draft.aiContent) ??
      cleanText(draft.originalContent),
    sourceName: cleanText(draft.editorSourceName) ?? draft.originalSourceName.trim(),
    originalUrl: cleanText(draft.editorOriginalUrl) ?? cleanText(draft.originalUrl),
    publishedAt: draft.editorPublishedAt ?? draft.originalPublishedAt ?? draft.collectedAt,
    tags: normalizeTags(draft.editorTags.length > 0 ? draft.editorTags : draft.aiTags),
  };
}

export function selectPublishableAssets(
  assets: readonly PublishableAssetInput[],
): PublishableAsset[] {
  const publishable: PublishableAsset[] = [];

  for (const asset of assets) {
    const selected = ['APPROVED', 'PROMOTING', 'PROMOTED', 'PROMOTION_FAILED'].includes(
      asset.status,
    );
    if (!selected) continue;

    if (asset.status !== 'PROMOTED') {
      throw new PublicationValidationError(`Selected asset ${asset.id} has not been promoted`);
    }
    if (asset.authorization !== 'ALLOWED') {
      throw new PublicationValidationError(
        `Promoted asset ${asset.id} does not have confirmed publication authorization`,
      );
    }
    if (!asset.promotedMediaId) {
      throw new PublicationValidationError(`Promoted asset ${asset.id} is missing promotedMediaId`);
    }
    publishable.push({ ...asset, promotedMediaId: asset.promotedMediaId });
  }

  return publishable.sort(
    (left, right) =>
      Number(right.isCover) - Number(left.isCover) ||
      left.sortOrder - right.sortOrder ||
      left.id.localeCompare(right.id),
  );
}

function readNonEmptyString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

export function parseRelationSuggestions(value: unknown): RelationSuggestion[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const relations: RelationSuggestion[] = [];

  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const targetType = readNonEmptyString(record.targetType ?? record.type, 50);
    const targetId = readNonEmptyString(record.targetId ?? record.id, 200);
    const requestedRelationType = readNonEmptyString(record.relationType, 50) ?? 'related';
    if (
      !targetType ||
      !targetId ||
      !ALLOWED_RELATION_TARGETS.has(targetType) ||
      !ALLOWED_RELATION_TYPES.has(requestedRelationType)
    ) {
      continue;
    }

    const key = `${targetType}:${targetId}:${requestedRelationType}`;
    if (seen.has(key)) continue;
    seen.add(key);
    relations.push({
      targetType,
      targetId,
      relationType: requestedRelationType,
      note: readNonEmptyString(record.note, 1_000),
      sortOrder:
        typeof record.sortOrder === 'number' && Number.isInteger(record.sortOrder)
          ? Math.max(0, Math.min(record.sortOrder, 10_000))
          : relations.length,
    });
  }

  return relations.slice(0, 50);
}

export type InterviewMetadata = {
  mediaType: 'VIDEO' | 'AUDIO' | 'TEXT';
  host?: string;
  location?: string;
  duration?: string;
  embedUrl?: string;
};

function jsonRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function validHttpsUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.hostname && !parsed.username && !parsed.password
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

export function parseInterviewMetadata(
  editorMetadata: unknown,
  rawPayload: unknown,
  assets: readonly PublishableAsset[],
): InterviewMetadata {
  const manualRecord = jsonRecord(editorMetadata);
  const rawRecord = jsonRecord(rawPayload) ?? {};
  const nestedRawRecord = jsonRecord(rawRecord.interviewMetadata);
  const record = manualRecord ?? nestedRawRecord ?? rawRecord;
  const requestedType = readNonEmptyString(
    record.interviewMediaType ?? record.mediaType,
    20,
  )?.toUpperCase();
  const inferredType = assets.some((asset) => asset.type === 'VIDEO')
    ? 'VIDEO'
    : assets.some((asset) => asset.type === 'AUDIO')
      ? 'AUDIO'
      : 'TEXT';
  const mediaType = ['VIDEO', 'AUDIO', 'TEXT'].includes(requestedType ?? '')
    ? (requestedType as InterviewMetadata['mediaType'])
    : inferredType;

  return {
    mediaType,
    host: readNonEmptyString(record.host, 200),
    location: readNonEmptyString(record.location, 200),
    duration: readNonEmptyString(record.duration, 100),
    embedUrl: manualRecord
      ? validHttpsUrl(readNonEmptyString(manualRecord.embedUrl, 2_048))
      : undefined,
  };
}
