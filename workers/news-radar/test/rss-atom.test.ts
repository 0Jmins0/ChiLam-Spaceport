import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { RadarConfig } from '#src/config';
import { RadarDatabase } from '#src/database';
import { JobQueue } from '#src/queue';
import { RSS_FETCH_JOB_KIND, RssAtomAdapter } from '#src/rss-atom';
import { SafeHttpClient } from '#src/safe-http';
import type { HttpTransport, SafeHttpResponse } from '#src/safe-http';
import { StateStore } from '#src/state';

const feedOne = `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>
  <item><guid>one</guid><title>First</title><link>https://example.com/one</link>
  <pubDate>Fri, 27 Nov 2026 01:00:00 GMT</pubDate><description>First summary</description></item>
</channel></rss>`;
const feedTwo = `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>
  <item><guid>two</guid><title>Second</title><link>https://example.com/two</link>
  <pubDate>Fri, 27 Nov 2026 02:00:00 GMT</pubDate><description>Second summary</description></item>
  <item><guid>one</guid><title>First</title><link>https://example.com/one</link>
  <pubDate>Fri, 27 Nov 2026 01:00:00 GMT</pubDate><description>First summary</description></item>
</channel></rss>`;

function config(): RadarConfig['feeds'] {
  return {
    lookbackDays: 7,
    schedulerIntervalMs: 60_000,
    maxRedirects: 3,
    maxResponseBytes: 1024 * 1024,
    userAgent: 'test',
    sources: [
      {
        key: 'source-a',
        name: 'Source A',
        url: 'https://feeds.example.com/rss.xml',
        enabled: true,
        intervalMs: 60_000,
        maxItemsPerPoll: 20,
      },
    ],
  };
}

function response(
  status: number,
  body = '',
  headers: Record<string, string> = {},
): SafeHttpResponse {
  return {
    status,
    headers,
    body: Buffer.from(body),
    url: 'https://feeds.example.com/rss.xml',
    remoteAddress: '93.184.216.34',
  };
}

async function withAdapter(
  responses: SafeHttpResponse[],
  run: (context: {
    adapter: RssAtomAdapter;
    database: RadarDatabase;
    queue: JobQueue;
    state: StateStore;
    requests: Array<Record<string, string>>;
  }) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-rss-'));
  const database = new RadarDatabase(join(directory, 'test.sqlite'));
  database.migrate();
  const queue = new JobQueue(database);
  const state = new StateStore(database);
  const requests: Array<Record<string, string>> = [];
  const transport: HttpTransport = async (request) => {
    requests.push(request.headers);
    const next = responses.shift();
    if (!next) throw new Error('No mock response available');
    return next;
  };
  const adapter = new RssAtomAdapter(
    config(),
    queue,
    state,
    (source) =>
      new SafeHttpClient({
        resolver: async () => [{ address: '93.184.216.34', family: 4 }],
        transport,
        maxRedirects: 3,
        maxResponseBytes: 1024 * 1024,
        timeoutMs: source.requestTimeoutMs,
        userAgent: 'test',
      }),
  );
  try {
    adapter.syncConfiguredSources();
    await run({ adapter, database, queue, state, requests });
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function runScheduledFetch(
  adapter: RssAtomAdapter,
  queue: JobQueue,
  now: Date,
): Promise<Awaited<ReturnType<RssAtomAdapter['process']>>> {
  assert.equal(adapter.scheduleDue(now), 1);
  const job = queue.claim('fetch_job', 'test-worker', now);
  assert.equal(job?.kind, RSS_FETCH_JOB_KIND);
  const result = await adapter.process(job!, now);
  queue.complete('fetch_job', job!.id, 'test-worker', result, now);
  return result;
}

test('uses ETag/Last-Modified, persists checkpoints, and only queues new feed items', async () => {
  await withAdapter(
    [
      response(200, feedOne, {
        'content-type': 'application/rss+xml',
        etag: '"v1"',
        'last-modified': 'Fri, 27 Nov 2026 01:00:00 GMT',
      }),
      response(304),
      response(200, feedTwo, { 'content-type': 'application/rss+xml', etag: '"v2"' }),
    ],
    async ({ adapter, database, queue, state, requests }) => {
      const start = new Date('2026-11-27T03:00:00.000Z');
      assert.equal((await runScheduledFetch(adapter, queue, start)).newItems, 1);
      assert.equal(
        (await runScheduledFetch(adapter, queue, new Date(start.getTime() + 60_000))).outcome,
        'NOT_MODIFIED',
      );
      assert.equal(
        (await runScheduledFetch(adapter, queue, new Date(start.getTime() + 120_000))).newItems,
        1,
      );

      assert.equal(requests[1]['if-none-match'], '"v1"');
      assert.equal(requests[1]['if-modified-since'], 'Fri, 27 Nov 2026 01:00:00 GMT');
      const aiJobs = database.connection
        .prepare('SELECT payload_json FROM ai_job ORDER BY created_at')
        .all() as Array<{ payload_json: string }>;
      assert.equal(aiJobs.length, 2);
      const runReports = database.connection
        .prepare('SELECT payload_json FROM outbox ORDER BY created_at')
        .all() as Array<{ payload_json: string }>;
      assert.equal(runReports.length, 3);
      assert.ok(
        runReports.every(
          (row) => JSON.parse(row.payload_json).submission.run.outcome === 'SUCCESS',
        ),
      );
      assert.match(aiJobs[0].payload_json, /ingestionCandidate/);
      const source = state.getSource('source-a');
      assert.equal(source?.etag, '"v2"');
      assert.match(source?.checkpoint ?? '', /latestPublishedAt/);
    },
  );
});

test('only queues recent or undated items and checkpoints skipped feed entries', async () => {
  const mixedFeed = `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>
    <item><guid>fresh</guid><title>Fresh</title><link>https://example.com/fresh</link>
    <pubDate>Thu, 26 Nov 2026 01:00:00 GMT</pubDate><description>Fresh summary</description></item>
    <item><guid>old</guid><title>Old</title><link>https://example.com/old</link>
    <pubDate>Thu, 19 Nov 2026 01:00:00 GMT</pubDate><description>Old summary</description></item>
    <item><guid>undated</guid><title>Undated</title><link>https://example.com/undated</link>
    <description>Undated summary</description></item>
    <item><title>No URL</title><description>No URL summary</description></item>
  </channel></rss>`;
  await withAdapter(
    [response(200, mixedFeed, { 'content-type': 'application/rss+xml' })],
    async ({ adapter, database, queue, state }) => {
      const now = new Date('2026-11-27T03:00:00.000Z');
      const result = await runScheduledFetch(adapter, queue, now);
      assert.equal(result.newItems, 2);
      const jobs = database.connection
        .prepare('SELECT payload_json FROM ai_job ORDER BY created_at')
        .all() as Array<{ payload_json: string }>;
      assert.equal(jobs.length, 2);
      assert.match(jobs[0].payload_json, /candidateFingerprint/);
      assert.match(jobs[0].payload_json, /collectedAt/);
      const checkpoint = state.getSource('source-a')?.checkpoint ?? '';
      const parsed = JSON.parse(checkpoint) as { seen: string[] };
      assert.equal(parsed.seen.length, 4);
    },
  );
});

test('records restricted access separately from a no-update response', async () => {
  await withAdapter([response(403)], async ({ adapter, database, queue, state }) => {
    const result = await runScheduledFetch(adapter, queue, new Date('2026-11-27T04:00:00.000Z'));
    assert.equal(result.outcome, 'ACCESS_RESTRICTED');
    const source = state.getSource<{ lastOutcome: string }>('source-a');
    assert.equal(source?.status, 'ACCESS_RESTRICTED');
    assert.equal(source?.metadata.lastOutcome, 'ACCESS_RESTRICTED');
    assert.equal(source?.failureCount, 1);
    const outbox = database.connection.prepare('SELECT payload_json FROM outbox').get() as {
      payload_json: string;
    };
    const submission = JSON.parse(outbox.payload_json).submission;
    assert.equal(submission.run.outcome, 'INACCESSIBLE');
    assert.deepEqual(submission.drafts, []);
    assert.deepEqual(submission.assets, []);
  });
});

test('queues a failed run report before preserving fetch retry behavior', async () => {
  await withAdapter([response(500)], async ({ adapter, database, queue }) => {
    const now = new Date('2026-11-27T04:30:00.000Z');
    assert.equal(adapter.scheduleDue(now), 1);
    const job = queue.claim('fetch_job', 'test-worker', now);
    assert.ok(job);
    await assert.rejects(() => adapter.process(job!, now), /HTTP 500/);
    const outbox = database.connection.prepare('SELECT payload_json FROM outbox').get() as {
      payload_json: string;
    };
    const submission = JSON.parse(outbox.payload_json).submission;
    assert.equal(submission.run.outcome, 'FAILED');
    assert.equal(submission.run.failedCount, 1);
    assert.equal(job?.status, 'RUNNING');
  });
});

test('schedules an enabled RSS source stored only in source_state', async () => {
  await withAdapter([], async ({ adapter, state }) => {
    state.upsertSource({
      sourceKey: 'sqlite-only',
      sourceName: 'SQLite Source',
      metadata: {
        adapter: 'RSS_ATOM',
        url: 'https://sqlite.example.com/feed.xml',
        enabled: true,
        intervalMs: 300_000,
        priority: 1,
        requestTimeoutMs: 30_000,
        maxItemsPerPoll: 25,
      },
    });
    assert.equal(adapter.scheduleDue(new Date('2026-11-27T05:00:00.000Z')), 2);
  });
});

test('does not report a residual fetch job after its source is disabled', async () => {
  await withAdapter([], async ({ adapter, database, queue, state }) => {
    const now = new Date('2026-11-27T05:30:00.000Z');
    assert.equal(adapter.scheduleDue(now), 1);
    const job = queue.claim('fetch_job', 'test-worker', now);
    assert.ok(job);
    const source = state.getSource<{
      enabled: boolean;
      adapter: 'RSS_ATOM';
      url: string;
      intervalMs: number;
      priority: number;
      requestTimeoutMs: number;
      maxItemsPerPoll: number;
    }>('source-a');
    assert.ok(source);
    state.updateSource({
      sourceKey: 'source-a',
      status: 'DISABLED',
      metadata: { ...source!.metadata, enabled: false },
      now,
    });

    const result = await adapter.process(job!, now);
    assert.equal(result.outcome, 'DISABLED');
    const outboxCount = database.connection
      .prepare('SELECT COUNT(*) AS count FROM outbox')
      .get() as { count: number };
    assert.equal(outboxCount.count, 0);
    assert.equal(state.getSource('source-a')?.status, 'DISABLED');
  });
});
