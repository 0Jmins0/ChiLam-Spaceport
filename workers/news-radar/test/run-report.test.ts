import assert from 'node:assert/strict';
import test from 'node:test';

import { RadarDatabase } from '#src/database';
import { JobQueue } from '#src/queue';
import { enqueueFetchRunReport } from '#src/run-report';
import type { QueueJob } from '#src/types';

function job(id: string, attempts: number): QueueJob {
  return {
    id,
    queue: 'fetch_job',
    kind: 'rss_atom_fetch',
    sourceKey: 'source-a',
    dedupeKey: `fetch:${id}`,
    payload: { sourceKey: 'source-a' },
    result: null,
    status: 'RUNNING',
    priority: 100,
    attempts,
    maxAttempts: 3,
    availableAt: '2026-11-27T08:00:00.000Z',
    lockedBy: 'worker-1',
    lockedAt: '2026-11-27T08:00:00.000Z',
    lastError: null,
    createdAt: '2026-11-27T08:00:00.000Z',
    updatedAt: '2026-11-27T08:00:00.000Z',
  };
}

test('queues idempotent run-only SUCCESS, INACCESSIBLE, and FAILED submissions per attempt', () => {
  const database = new RadarDatabase(':memory:');
  database.migrate();
  const queue = new JobQueue(database);
  const finishedAt = new Date('2026-11-27T08:00:30.000Z');
  try {
    const inputs = [
      {
        job: job('success-job', 1),
        outcome: 'SUCCESS' as const,
        discoveredCount: 5,
        duplicateCount: 2,
        failedCount: 0,
        checkpoint: JSON.stringify({ latestPublishedAt: '2026-11-27T07:00:00.000Z' }),
      },
      {
        job: job('restricted-job', 1),
        outcome: 'INACCESSIBLE' as const,
        discoveredCount: 0,
        duplicateCount: 0,
        failedCount: 1,
        error: 'Feed access is restricted',
      },
      {
        job: job('failed-job', 2),
        outcome: 'FAILED' as const,
        discoveredCount: 0,
        duplicateCount: 0,
        failedCount: 1,
        error: new Error('GET https://example.test/feed?token=secret failed'),
      },
    ];
    for (const input of inputs) {
      const report = {
        ...input,
        sourceKey: 'source-a',
        sourceName: 'Source A',
        finishedAt,
      };
      assert.equal(enqueueFetchRunReport(queue, report).inserted, true);
      assert.equal(enqueueFetchRunReport(queue, report).inserted, false);
    }

    const rows = database.connection
      .prepare('SELECT dedupe_key, payload_json FROM outbox ORDER BY created_at, dedupe_key')
      .all() as Array<{ dedupe_key: string; payload_json: string }>;
    assert.equal(rows.length, 3);
    const submissions = rows.map((row) => JSON.parse(row.payload_json).submission);
    assert.deepEqual(submissions.map((submission) => submission.run.outcome).sort(), [
      'FAILED',
      'INACCESSIBLE',
      'SUCCESS',
    ]);
    for (const submission of submissions) {
      assert.deepEqual(submission.drafts, []);
      assert.deepEqual(submission.assets, []);
    }
    const success = submissions.find((submission) => submission.run.outcome === 'SUCCESS');
    assert.equal(success.run.discoveredCount, 5);
    assert.equal(success.run.duplicateCount, 2);
    assert.equal(success.run.checkpoint, '2026-11-27T07:00:00.000Z');
    const failed = submissions.find((submission) => submission.run.outcome === 'FAILED');
    assert.equal(failed.run.errors[0].retryable, true);
    assert.doesNotMatch(failed.run.errors[0].message, /token=secret/);
    assert.match(
      rows.find((row) => row.dedupe_key.includes('failed-job'))?.dedupe_key ?? '',
      /:2$/,
    );
  } finally {
    database.close();
  }
});
