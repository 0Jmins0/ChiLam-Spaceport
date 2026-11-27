import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { RadarDatabase } from '#src/database';
import { JobQueue } from '#src/queue';
import { StateStore } from '#src/state';

function withDatabase(run: (database: RadarDatabase) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-'));
  const database = new RadarDatabase(join(directory, 'test.sqlite'));
  try {
    database.migrate();
    run(database);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

test('creates the WAL schema and all required tables', () => {
  withDatabase((database) => {
    const journal = database.connection.prepare('PRAGMA journal_mode').get() as {
      journal_mode: string;
    };
    assert.equal(journal.journal_mode, 'wal');
    const tables = database.connection
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    for (const table of [
      'source_state',
      'fetch_job',
      'ai_job',
      'asset_job',
      'dedupe_record',
      'outbox',
      'checkpoint',
      'run_metric',
      'dead_letter',
    ]) {
      assert.ok(tables.includes(table), `missing table ${table}`);
    }
  });
});

test('claims once, retries, and moves exhausted jobs to dead letter', () => {
  withDatabase((database) => {
    const queue = new JobQueue(database);
    const now = new Date('2026-11-27T00:00:00.000Z');
    const id = queue.enqueue(
      'ai_job',
      { kind: 'classify', payload: { title: 'news' }, maxAttempts: 2 },
      now,
    );

    const first = queue.claim('ai_job', 'worker-a', now);
    assert.equal(first?.id, id);
    assert.equal(first?.attempts, 1);
    assert.equal(queue.claim('ai_job', 'worker-b', now), null);
    assert.equal(queue.fail('ai_job', id, 'worker-a', new Error('temporary'), 1000, now), 'RETRY');
    assert.equal(queue.claim('ai_job', 'worker-a', now), null);

    const retryAt = new Date(now.getTime() + 1000);
    const second = queue.claim('ai_job', 'worker-a', retryAt);
    assert.equal(second?.attempts, 2);
    assert.equal(
      queue.fail('ai_job', id, 'worker-a', new Error('permanent'), 1000, retryAt),
      'DEAD',
    );

    const dead = database.connection
      .prepare('SELECT * FROM dead_letter WHERE job_id = ?')
      .get(id) as {
      attempts: number;
      error: string;
    };
    assert.equal(dead.attempts, 2);
    assert.equal(dead.error, 'permanent');
  });
});

test('persists checkpoints and source state', () => {
  withDatabase((database) => {
    const state = new StateStore(database);
    state.setCheckpoint('rss', 'source-a', { cursor: 7 });
    assert.deepEqual(state.getCheckpoint('rss', 'source-a'), { cursor: 7 });

    state.upsertSource({ sourceKey: 'source-a', sourceName: 'Source A' });
    state.markSourceResult('source-a', false, new Date('2026-11-27T01:00:00.000Z'));
    const row = database.connection
      .prepare('SELECT failure_count, last_failure_at FROM source_state WHERE source_key = ?')
      .get('source-a') as { failure_count: number; last_failure_at: string };
    assert.equal(row.failure_count, 1);
    assert.equal(row.last_failure_at, '2026-11-27T01:00:00.000Z');
  });
});
