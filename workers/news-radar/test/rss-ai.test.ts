import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { NEWS_ANALYSIS_SCHEMA } from '#src/ai-tasks';
import { RadarDatabase } from '#src/database';
import { sha256 } from '#src/dedupe';
import type { OllamaProvider, StructuredInferenceResult } from '#src/ollama';
import { JobQueue } from '#src/queue';
import { RSS_AI_JOB_KIND } from '#src/rss-atom';
import {
  FEED_MEDIA_RIGHTS_NOTE,
  MISSING_SOURCE_DATE_UNCERTAINTY,
  RssAiOrchestrator,
} from '#src/rss-ai';
import type { NormalizedFeedItem } from '#src/types';

const relevantResult = {
  relevant: true,
  suggestedTitle: '建议标题',
  simplifiedChineseSummary: '简体中文摘要',
  category: 'NEWS',
  targetType: 'NEWS_ARTICLE' as const,
  priority: 'A' as const,
  tags: ['采访', '采访'],
  exclusiveCandidate: true,
  exclusiveEvidence: 'Source text explicitly labels the item as an exclusive interview.',
  uncertainties: ['Interview date needs verification.'],
};

function provider(
  data: typeof relevantResult | { relevant: false },
): Pick<OllamaProvider, 'runStructured'> {
  return {
    async runStructured<T>(): Promise<StructuredInferenceResult<T>> {
      const normalized =
        'suggestedTitle' in data
          ? data
          : {
              relevant: false,
              suggestedTitle: 'Not relevant',
              simplifiedChineseSummary: 'Not relevant',
              category: 'NEWS',
              targetType: 'NEWS_ARTICLE',
              priority: 'C',
              tags: [],
              exclusiveCandidate: false,
              uncertainties: [],
            };
      return { data: normalized as T, model: 'qwen3.5:4b', elapsedMs: 10 };
    },
  };
}

function candidate(overrides: Partial<NormalizedFeedItem> = {}): NormalizedFeedItem {
  return {
    externalId: 'feed-item-1',
    title: 'Original title',
    url: 'https://example.com/news/one',
    publishedAt: null,
    updatedAt: null,
    summary: 'Verified feed summary.',
    sourceName: 'Source A',
    sourceKey: 'source-a',
    feedUrl: 'https://example.com/feed.xml',
    media: [],
    ...overrides,
  };
}

function withQueue(
  run: (database: RadarDatabase, queue: JobQueue) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-rss-ai-'));
  const database = new RadarDatabase(join(directory, 'test.sqlite'));
  database.migrate();
  return run(database, new JobQueue(database)).finally(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
}

function enqueueAndClaim(queue: JobQueue, item: NormalizedFeedItem, now: Date) {
  queue.enqueue(
    'ai_job',
    {
      kind: RSS_AI_JOB_KIND,
      sourceKey: item.sourceKey,
      priority: 3,
      payload: {
        messages: [{ role: 'user', content: 'analyze' }],
        schema: NEWS_ANALYSIS_SCHEMA,
        allowFallback: true,
        candidateFingerprint: 'a'.repeat(64),
        collectedAt: now.toISOString(),
        ingestionCandidate: item,
      },
    },
    now,
  );
  return queue.claim('ai_job', 'worker-1', now)!;
}

test('queues one stable ingestion v1 outbox submission for a relevant RSS item', async () => {
  await withQueue(async (database, queue) => {
    const now = new Date('2026-11-27T08:00:00.000Z');
    const job = enqueueAndClaim(queue, candidate(), now);
    const orchestrator = new RssAiOrchestrator(provider(relevantResult), queue, () => now);
    const first = (await orchestrator.process(job)) as { outboxQueued: boolean };
    const second = (await orchestrator.process(job)) as { outboxQueued: boolean };
    assert.equal(first.outboxQueued, true);
    assert.equal(second.outboxQueued, false);

    const rows = database.connection.prepare('SELECT * FROM outbox').all() as Array<{
      dedupe_key: string;
      payload_json: string;
    }>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].dedupe_key, `rss-outbox:${'a'.repeat(64)}`);
    const payload = JSON.parse(rows[0].payload_json) as {
      idempotencyKey: string;
      submission: {
        run: { clientRunId: string; mode: string; sourceKey: string };
        drafts: Array<Record<string, unknown>>;
        assets: unknown[];
      };
    };
    assert.equal(payload.idempotencyKey, `rss-ingest-v1:${'a'.repeat(64)}`);
    assert.equal(payload.submission.run.clientRunId, `rss-run-${'a'.repeat(64)}`);
    assert.equal(payload.submission.run.mode, 'RSS');
    assert.equal(payload.submission.run.sourceKey, 'source-a');
    assert.equal(payload.submission.drafts[0].clientDraftId, `rss-draft-${'a'.repeat(64)}`);
    assert.equal(payload.submission.drafts[0].aiModel, 'qwen3.5:4b');
    assert.equal(payload.submission.drafts[0].aiProcessedAt, now.toISOString());
    assert.equal(payload.submission.drafts[0].rawText, 'Verified feed summary.');
    assert.deepEqual(payload.submission.drafts[0].tags, ['采访']);
    assert.deepEqual(payload.submission.drafts[0].uncertainties, [
      MISSING_SOURCE_DATE_UNCERTAINTY,
      'Interview date needs verification.',
    ]);
    assert.deepEqual(payload.submission.assets, []);
  });
});

test('completes an irrelevant RSS analysis without creating outbox work', async () => {
  await withQueue(async (database, queue) => {
    const now = new Date('2026-11-27T08:00:00.000Z');
    const job = enqueueAndClaim(
      queue,
      candidate({
        publishedAt: now.toISOString(),
        media: [{ url: 'https://example.com/image.jpg', type: 'IMAGE' }],
      }),
      now,
    );
    const result = (await new RssAiOrchestrator(
      provider({ relevant: false }),
      queue,
      () => now,
    ).process(job)) as { relevant: boolean; outboxQueued: boolean };
    assert.deepEqual(result, { relevant: false, model: 'qwen3.5:4b', outboxQueued: false });
    const count = database.connection.prepare('SELECT COUNT(*) AS count FROM outbox').get() as {
      count: number;
    };
    assert.equal(count.count, 0);
  });
});

test('adds stable UNKNOWN-rights assets only to relevant RSS submissions', async () => {
  await withQueue(async (database, queue) => {
    const now = new Date('2026-11-27T08:00:00.000Z');
    const item = candidate({
      media: [
        {
          url: 'https://cdn.example.com/photo.jpg?utm_source=feed',
          type: 'IMAGE',
          mimeType: 'image/jpeg',
        },
        { url: 'https://cdn.example.com/video.mp4', type: 'VIDEO', mimeType: 'video/mp4' },
      ],
    });
    const job = enqueueAndClaim(queue, item, now);
    const orchestrator = new RssAiOrchestrator(provider(relevantResult), queue, () => now);
    await orchestrator.process(job);
    await orchestrator.process(job);

    const rows = database.connection.prepare('SELECT payload_json FROM outbox').all() as Array<{
      payload_json: string;
    }>;
    assert.equal(rows.length, 1);
    const submission = JSON.parse(rows[0].payload_json).submission as {
      drafts: Array<{ clientDraftId: string; assetIds: string[] }>;
      assets: Array<Record<string, unknown>>;
    };
    const draft = submission.drafts[0];
    const expectedImageId = `rss-asset-${sha256(`${draft.clientDraftId}\nhttps://cdn.example.com/photo.jpg`)}`;
    const expectedVideoId = `rss-asset-${sha256(`${draft.clientDraftId}\nhttps://cdn.example.com/video.mp4`)}`;
    assert.deepEqual(draft.assetIds, [expectedImageId, expectedVideoId]);
    assert.deepEqual(submission.assets, [
      {
        clientAssetId: expectedImageId,
        clientDraftId: draft.clientDraftId,
        type: 'IMAGE',
        sourceUrl: 'https://cdn.example.com/photo.jpg',
        originalPageUrl: 'https://example.com/news/one',
        discoveredAt: now.toISOString(),
        mimeType: 'image/jpeg',
        rightsStatus: 'UNKNOWN',
        rightsNote: FEED_MEDIA_RIGHTS_NOTE,
        sortOrder: 0,
      },
      {
        clientAssetId: expectedVideoId,
        clientDraftId: draft.clientDraftId,
        type: 'VIDEO',
        sourceUrl: 'https://cdn.example.com/video.mp4',
        originalPageUrl: 'https://example.com/news/one',
        discoveredAt: now.toISOString(),
        mimeType: 'video/mp4',
        rightsStatus: 'UNKNOWN',
        rightsNote: FEED_MEDIA_RIGHTS_NOTE,
        sortOrder: 1,
      },
    ]);
    for (const asset of submission.assets) {
      assert.equal('localCacheKey' in asset, false);
      assert.equal('sha256' in asset, false);
      assert.equal('credit' in asset, false);
    }
  });
});

test('refuses an RSS AI candidate without an original URL', async () => {
  await withQueue(async (_database, queue) => {
    const now = new Date('2026-11-27T08:00:00.000Z');
    const job = enqueueAndClaim(queue, candidate({ url: null }), now);
    await assert.rejects(
      new RssAiOrchestrator(provider(relevantResult), queue, () => now).process(job),
      /URL is missing/,
    );
  });
});

test('rejects an invalid supplied fingerprint and omits a null source summary', async () => {
  await withQueue(async (database, queue) => {
    const now = new Date('2026-11-27T08:00:00.000Z');
    const item = candidate({ summary: null as unknown as string });
    const job = enqueueAndClaim(queue, item, now);
    (job.payload as { candidateFingerprint: string }).candidateFingerprint = '../not-a-hash';
    const oversized = {
      ...relevantResult,
      suggestedTitle: ` ${'T'.repeat(600)} `,
      simplifiedChineseSummary: ` ${'S'.repeat(6000)} `,
      category: ` ${'C'.repeat(200)} `,
      exclusiveEvidence: ` ${'E'.repeat(3000)} `,
    };
    await new RssAiOrchestrator(provider(oversized), queue, () => now).process(job);

    const row = database.connection
      .prepare('SELECT dedupe_key, payload_json FROM outbox')
      .get() as {
      dedupe_key: string;
      payload_json: string;
    };
    const fingerprint = sha256(item.url!);
    assert.equal(row.dedupe_key, `rss-outbox:${fingerprint}`);
    const payload = JSON.parse(row.payload_json) as {
      idempotencyKey: string;
      submission: { drafts: Array<Record<string, unknown>> };
    };
    assert.equal(payload.idempotencyKey, `rss-ingest-v1:${fingerprint}`);
    const draft = payload.submission.drafts[0];
    assert.equal('rawText' in draft, false);
    assert.equal(String(draft.aiTitle).length, 500);
    assert.equal(String(draft.aiSummary).length, 5000);
    assert.equal(String(draft.aiCategory).length, 120);
    assert.equal(String(draft.exclusiveEvidence).length, 2000);
  });
});
