import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { AgentRequestOptions } from '#src/agent-client';
import { ASSET_ACQUISITION_JOB_KIND } from '#src/asset-acquisition';
import {
  ASSET_PROMOTION_JOB_KIND,
  AssetPromotionRuntime,
  type AssetPromotionCommand,
} from '#src/asset-promotion';
import type { RadarConfig } from '#src/config';
import { RadarDatabase } from '#src/database';
import type { PresignedUploadCommand } from '#src/presigned-upload';
import { JobQueue } from '#src/queue';
import type { VerifiedCandidateFile } from '#src/secure-cache';

const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('promotion')]);
const sha256 = createHash('sha256').update(png).digest('hex');

function command(overrides: Partial<AssetPromotionCommand> = {}): AssetPromotionCommand {
  return {
    commandId: 'asset-1',
    type: 'PROMOTE_ASSET',
    assetId: 'asset-1',
    draftId: 'draft-1',
    localCacheKey: 'assets/candidate.png',
    objectKey: 'images/ingestion/draft-1/asset-1.png',
    expected: { sha256, mimeType: 'image/png', fileSize: png.length },
    upload: {
      key: 'images/ingestion/draft-1/asset-1.png',
      uploadUrl: 'https://uploads.example.test/object',
      requiredHeaders: {
        'content-type': 'image/png',
        'content-length': String(png.length),
        'x-amz-meta-sha256': sha256,
      },
    },
    leaseExpiresAt: '2099-01-01T00:00:00.000Z',
    ...overrides,
  };
}

class FakeAgent {
  polls = 0;
  private readonly nextCommand: AssetPromotionCommand | null;
  readonly completions: Array<{
    assetId: string;
    payload: { success: boolean; objectKey: string; leaseExpiresAt: string; error?: string };
    options?: AgentRequestOptions;
  }> = [];

  constructor(nextCommand: AssetPromotionCommand | null) {
    this.nextCommand = nextCommand;
  }

  async pollCommands<T>(options: AgentRequestOptions = {}): Promise<T> {
    void options;
    this.polls += 1;
    return { data: { requestId: `poll-${this.polls}`, command: this.nextCommand } } as T;
  }

  async completeAsset<T>(
    assetId: string,
    payload: { success: boolean; objectKey: string; leaseExpiresAt: string; error?: string },
    options?: AgentRequestOptions,
  ): Promise<T> {
    this.completions.push({ assetId, payload, options });
    return { data: { duplicate: false } } as T;
  }
}

function promotionConfig(cacheRoot: string, maxAttempts: number): RadarConfig['assetPromotion'] {
  return {
    enabled: true,
    cacheRoot,
    pollIntervalMs: 1000,
    maxAttempts,
    maxErrorLength: 40,
    uploadTimeoutMs: 1000,
    downloadTimeoutMs: 1000,
    maxDownloadRedirects: 3,
  };
}

async function withRuntime(
  nextCommand: AssetPromotionCommand,
  maxAttempts: number,
  run: (context: {
    runtime: AssetPromotionRuntime;
    agent: FakeAgent;
    queue: JobQueue;
    database: RadarDatabase;
    file: string;
    uploads: number[];
  }) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-promotion-'));
  const cacheRoot = join(directory, 'cache');
  mkdirSync(join(cacheRoot, 'assets'), { recursive: true });
  const file = join(cacheRoot, 'assets', 'candidate.png');
  writeFileSync(file, png);
  const database = new RadarDatabase(join(directory, 'worker.sqlite'));
  database.migrate();
  const queue = new JobQueue(database);
  const agent = new FakeAgent(nextCommand);
  const uploads: number[] = [];
  const uploader = {
    async upload(candidate: VerifiedCandidateFile, upload: PresignedUploadCommand) {
      void upload;
      uploads.push(candidate.size);
    },
  };
  const runtime = new AssetPromotionRuntime(
    promotionConfig(cacheRoot, maxAttempts),
    agent,
    queue,
    uploader,
  );
  try {
    await run({ runtime, agent, queue, database, file, uploads });
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

test('polls one command, executes serially, reports success, and keeps the local file', async () => {
  await withRuntime(command(), 2, async ({ runtime, agent, queue, file, uploads }) => {
    const jobId = await runtime.pollOnce();
    assert.ok(jobId);
    assert.equal(await runtime.pollOnce(), null);
    assert.equal(agent.polls, 1);
    const job = queue.claim('asset_job', 'worker-a');
    assert.equal(job?.kind, ASSET_PROMOTION_JOB_KIND);
    const result = await runtime.process(job!);
    queue.complete('asset_job', job!.id, 'worker-a', result);

    assert.deepEqual(uploads, [png.length]);
    assert.equal(agent.completions.length, 1);
    assert.equal(agent.completions[0].payload.success, true);
    assert.equal(agent.completions[0].payload.leaseExpiresAt, command().leaseExpiresAt);
    assert.match(agent.completions[0].options?.idempotencyKey ?? '', /^asset-success:/);
    assert.equal(existsSync(file), true);
  });
});

test('polls acquisition commands into the same serial asset queue with stable lease dedupe', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-acquisition-poll-'));
  const cacheRoot = join(directory, 'cache');
  mkdirSync(cacheRoot, { recursive: true });
  const database = new RadarDatabase(join(directory, 'worker.sqlite'));
  database.migrate();
  const queue = new JobQueue(database);
  const acquisitionCommand = {
    commandId: 'command-acquire-1',
    type: 'ACQUIRE_ASSET' as const,
    assetId: 'asset-acquire-1',
    draftId: 'draft-1',
    sourceUrl: 'https://images.example.test/photo.png',
    originalPageUrl: 'https://example.test/article',
    expected: {
      maxBytes: 20 * 1024 * 1024,
      allowedMimeTypes: ['image/png' as const],
    },
    leaseExpiresAt: '2099-01-01T00:00:00.000Z',
  };
  const agent = new FakeAgent(null);
  agent.pollCommands = async <T>() =>
    ({ data: { requestId: 'poll', command: acquisitionCommand } }) as T;
  const acquisition = {
    async process() {
      return { assetId: acquisitionCommand.assetId, acquired: true, localCacheKey: 'assets/a.png' };
    },
  };
  const runtime = new AssetPromotionRuntime(
    promotionConfig(cacheRoot, 2),
    agent,
    queue,
    undefined,
    acquisition,
  );
  try {
    const jobId = await runtime.pollOnce();
    assert.ok(jobId);
    assert.equal(await runtime.pollOnce(), null);
    const job = queue.claim('asset_job', 'worker-a');
    assert.equal(job?.kind, ASSET_ACQUISITION_JOB_KIND);
    const payload = job?.payload as {
      successIdempotencyKey: string;
      failureIdempotencyKey: string;
    };
    assert.match(payload.successIdempotencyKey, /^asset-acquisition-success:[a-f0-9]{64}$/);
    assert.match(payload.failureIdempotencyKey, /^asset-acquisition-failure:[a-f0-9]{64}$/);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects an expired lease before upload and reports the exact lease generation', async () => {
  const expired = command({ leaseExpiresAt: '2020-01-01T00:00:00.000Z' });
  await withRuntime(expired, 2, async ({ runtime, agent, queue, uploads }) => {
    await runtime.pollOnce();
    const job = queue.claim('asset_job', 'worker-a');
    assert.ok(job);
    const result = await runtime.process(job!);
    queue.complete('asset_job', job!.id, 'worker-a', result);
    assert.equal(result.uploaded, false);
    assert.deepEqual(uploads, []);
    assert.equal(agent.completions.length, 1);
    assert.deepEqual(agent.completions[0].payload, {
      success: false,
      objectKey: expired.objectKey,
      leaseExpiresAt: expired.leaseExpiresAt,
      error: 'Promotion command lease expired before upload',
    });
  });
});

test('reports a bounded final failure and preserves dead-letter semantics', async () => {
  const invalid = command({
    expected: { sha256: '0'.repeat(64), mimeType: 'image/png', fileSize: png.length },
  });
  await withRuntime(invalid, 1, async ({ runtime, agent, queue, database, file, uploads }) => {
    await runtime.pollOnce();
    const job = queue.claim('asset_job', 'worker-a');
    assert.ok(job);
    let failure: Error | null = null;
    try {
      await runtime.process(job!);
    } catch (error) {
      failure = error as Error;
    }
    assert.ok(failure);
    assert.equal(agent.completions.length, 1);
    assert.equal(agent.completions[0].payload.success, false);
    assert.ok((agent.completions[0].payload.error?.length ?? 0) <= 40);
    assert.match(agent.completions[0].options?.idempotencyKey ?? '', /^asset-failure:/);
    assert.deepEqual(uploads, []);
    assert.equal(queue.fail('asset_job', job!.id, 'worker-a', failure!, 1000), 'DEAD');
    const dead = database.connection
      .prepare('SELECT COUNT(*) AS count FROM dead_letter WHERE job_id = ?')
      .get(job!.id) as { count: number };
    assert.equal(Number(dead.count), 1);
    assert.equal(existsSync(file), true);
  });
});
