import { sha256 } from '#src/dedupe';
import { JobQueue } from '#src/queue';
import type { QueueJob } from '#src/types';

export const RSS_RUN_REPORT_JOB_KIND = 'rss_run_v1_submit';

export type FetchRunOutcome = 'SUCCESS' | 'INACCESSIBLE' | 'FAILED';

export interface FetchRunReportInput {
  job: QueueJob;
  sourceKey: string;
  sourceName: string;
  outcome: FetchRunOutcome;
  discoveredCount: number;
  duplicateCount: number;
  failedCount: number;
  checkpoint?: string | null;
  error?: unknown;
  finishedAt: Date;
}

function boundedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1?[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 2_000);
}

function compactCheckpoint(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as { latestPublishedAt?: unknown };
    if (typeof parsed.latestPublishedAt === 'string') return parsed.latestPublishedAt.slice(0, 200);
  } catch {
    // Fall through to a stable hash when the source checkpoint is opaque.
  }
  return `sha256:${sha256(value)}`;
}

export function enqueueFetchRunReport(
  queue: JobQueue,
  input: FetchRunReportInput,
): { id: string; inserted: boolean } {
  const attempt = Math.max(1, input.job.attempts);
  const stableId = sha256(`${input.job.id}:${attempt}`).slice(0, 32);
  const startedAt = input.job.lockedAt ?? input.finishedAt.toISOString();
  const errorMessage = input.error === undefined ? undefined : boundedError(input.error);
  const submission = {
    schemaVersion: '1.0',
    submittedAt: input.finishedAt.toISOString(),
    run: {
      clientRunId: `rss-fetch-${stableId}`,
      sourceKey: input.sourceKey.slice(0, 100),
      sourceName: input.sourceName.slice(0, 200),
      collectorVersion: 'news-radar/0.1.0',
      mode: 'RSS',
      startedAt,
      finishedAt: input.finishedAt.toISOString(),
      outcome: input.outcome,
      discoveredCount: Math.max(0, input.discoveredCount),
      duplicateCount: Math.max(0, input.duplicateCount),
      failedCount: Math.max(0, input.failedCount),
      ...(compactCheckpoint(input.checkpoint)
        ? { checkpoint: compactCheckpoint(input.checkpoint) }
        : {}),
      ...(errorMessage
        ? {
            errors: [
              {
                code: input.outcome === 'INACCESSIBLE' ? 'ACCESS_RESTRICTED' : 'FETCH_FAILED',
                message: errorMessage,
                retryable: input.outcome === 'FAILED',
              },
            ],
          }
        : {}),
    },
    drafts: [],
    assets: [],
  };
  const dedupeKey = `rss-run-report:${input.job.id}:${attempt}`;
  return queue.enqueueIfAbsent(
    'outbox',
    {
      kind: RSS_RUN_REPORT_JOB_KIND,
      sourceKey: input.sourceKey,
      dedupeKey,
      priority: input.job.priority,
      payload: { submission, idempotencyKey: dedupeKey },
      maxAttempts: 5,
    },
    input.finishedAt,
  );
}
