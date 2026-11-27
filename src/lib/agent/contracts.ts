export const INGESTION_SCHEMA_VERSION = '1.0' as const;

export const INGESTION_LIMITS = {
  maxDrafts: 100,
  maxAssets: 500,
  maxAssetsPerDraft: 20,
  maxTagsPerDraft: 20,
  maxRelationsPerDraft: 20,
  maxUncertaintiesPerDraft: 20,
  maxRunErrors: 50,
  sourceKey: 100,
  sourceName: 200,
  collectorVersion: 50,
  clientId: 100,
  externalId: 300,
  title: 500,
  url: 2048,
  language: 35,
  rawText: 100_000,
  summary: 5_000,
  category: 120,
  model: 120,
  tag: 50,
  relationReason: 1_000,
  uncertainty: 1_000,
  errorCode: 100,
  errorMessage: 2_000,
  mimeType: 100,
  hash: 128,
  caption: 2_000,
  credit: 500,
  rightsNote: 2_000,
  localCacheKey: 500,
} as const;

export const INGESTION_TARGET_TYPES = ['NEWS_ARTICLE', 'SOCIAL_POST', 'INTERVIEW'] as const;
export type IngestionTargetType = (typeof INGESTION_TARGET_TYPES)[number];

export type IngestionSourcePlatform = string;

export const INGESTION_RUN_MODES = [
  'API',
  'RSS',
  'WEBHOOK',
  'WEB_MONITOR',
  'SEARCH',
  'MANUAL_JSON',
] as const;
export type IngestionRunMode = (typeof INGESTION_RUN_MODES)[number];

export const INGESTION_RUN_OUTCOMES = ['SUCCESS', 'PARTIAL', 'FAILED', 'INACCESSIBLE'] as const;
export type IngestionRunOutcome = (typeof INGESTION_RUN_OUTCOMES)[number];

export const INGESTION_PRIORITIES = ['S', 'A', 'B', 'C'] as const;
export type IngestionPriority = (typeof INGESTION_PRIORITIES)[number];

export const INGESTION_ASSET_TYPES = ['IMAGE', 'VIDEO', 'AUDIO', 'EMBED', 'FILE'] as const;
export type IngestionAssetType = (typeof INGESTION_ASSET_TYPES)[number];

export const INGESTION_RIGHTS_STATUSES = [
  'UNKNOWN',
  'ALLOWED',
  'EMBED_ONLY',
  'REFERENCE_ONLY',
  'PROHIBITED',
] as const;
export type IngestionRightsStatus = (typeof INGESTION_RIGHTS_STATUSES)[number];

export interface IngestionRunErrorV1 {
  code: string;
  message: string;
  retryable: boolean;
}

export interface IngestionRunV1 {
  clientRunId: string;
  sourceKey: string;
  sourceName: string;
  collectorVersion: string;
  mode: IngestionRunMode;
  startedAt: string;
  finishedAt: string;
  outcome: IngestionRunOutcome;
  discoveredCount: number;
  duplicateCount: number;
  failedCount: number;
  checkpoint?: string;
  errors?: IngestionRunErrorV1[];
}

export interface IngestionRelationSuggestionV1 {
  targetType: string;
  targetId: string;
  confidence: number;
  reason: string;
}

export interface IngestionDraftV1 {
  clientDraftId: string;
  externalContentId?: string;
  sourceName: string;
  sourcePlatform: IngestionSourcePlatform;
  originalTitle: string;
  originalUrl: string;
  canonicalUrl?: string;
  originalPublishedAt?: string;
  collectedAt: string;
  language?: string;
  rawText?: string;
  aiTitle?: string;
  aiSummary?: string;
  aiCategory?: string;
  aiModel?: string;
  aiProcessedAt?: string;
  targetType: IngestionTargetType;
  priority: IngestionPriority;
  exclusiveCandidate?: boolean;
  exclusiveEvidence?: string;
  tags?: string[];
  relationSuggestions?: IngestionRelationSuggestionV1[];
  assetIds?: string[];
  uncertainties?: string[];
}

export interface IngestionAssetV1 {
  clientAssetId: string;
  clientDraftId: string;
  type: IngestionAssetType;
  sourceUrl: string;
  originalPageUrl?: string;
  localCacheKey?: string;
  discoveredAt: string;
  mimeType?: string;
  byteSize?: number;
  width?: number;
  height?: number;
  durationSeconds?: number;
  sha256?: string;
  perceptualHash?: string;
  caption?: string;
  credit?: string;
  rightsStatus: IngestionRightsStatus;
  rightsNote?: string;
  suggestedCover?: boolean;
  sortOrder?: number;
}

export interface IngestionSubmissionV1 {
  schemaVersion: typeof INGESTION_SCHEMA_VERSION;
  submittedAt: string;
  run: IngestionRunV1;
  drafts: IngestionDraftV1[];
  assets: IngestionAssetV1[];
}

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

export type ValidationResult<T> =
  | { success: true; data: T }
  | { success: false; issues: ValidationIssue[] };
