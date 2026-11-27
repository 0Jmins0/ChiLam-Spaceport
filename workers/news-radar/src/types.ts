export const QUEUE_NAMES = ['fetch_job', 'ai_job', 'asset_job', 'outbox'] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];
export type JobStatus = 'PENDING' | 'RUNNING' | 'RETRY' | 'SUCCEEDED' | 'DEAD';

export interface QueueJob<T = unknown> {
  id: string;
  queue: QueueName;
  kind: string;
  sourceKey: string | null;
  dedupeKey: string | null;
  payload: T;
  result: unknown;
  status: JobStatus;
  priority: number;
  attempts: number;
  maxAttempts: number;
  availableAt: string;
  lockedBy: string | null;
  lockedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EnqueueJobInput<T = unknown> {
  id?: string;
  kind: string;
  sourceKey?: string;
  dedupeKey?: string;
  payload: T;
  priority?: number;
  maxAttempts?: number;
  availableAt?: string;
}

export interface QueueDepth {
  queue: QueueName;
  pending: number;
  running: number;
  retry: number;
  dead: number;
  oldestPendingAgeSeconds: number | null;
}

export interface GpuMetrics {
  available: boolean;
  name?: string;
  driverVersion?: string;
  utilizationPercent?: number;
  memoryUsedMiB?: number;
  memoryTotalMiB?: number;
  temperatureCelsius?: number;
  error?: string;
}

export type FeedMediaType = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'FILE';

export interface NormalizedFeedMedia {
  url: string;
  type: FeedMediaType;
  mimeType?: string;
}

export interface NormalizedFeedItem {
  externalId: string | null;
  title: string;
  url: string | null;
  publishedAt: string | null;
  updatedAt: string | null;
  summary: string;
  sourceName: string;
  sourceKey: string;
  feedUrl: string;
  media: NormalizedFeedMedia[];
}
