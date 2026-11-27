import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import test from 'node:test';

import type { AgentRequestOptions } from '#src/agent-client';
import {
  ASSET_ACQUISITION_JOB_KIND,
  AssetAcquisitionProcessor,
  MAX_ACQUISITION_BYTES,
  parseAssetAcquisitionCommand,
  stableAssetIdempotencyKey,
  type AssetAcquisitionCommand,
} from '#src/asset-acquisition';
import type { RadarConfig } from '#src/config';
import type { StructuredInferenceRequest } from '#src/ollama';
import type { SafeHttpGetOptions, SafeHttpResponse } from '#src/safe-http';
import type { QueueJob } from '#src/types';

const png = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.from('0000000d4948445200000003000000020806000000', 'hex'),
]);

function command(overrides: Partial<AssetAcquisitionCommand> = {}): AssetAcquisitionCommand {
  return {
    commandId: 'command-1',
    type: 'ACQUIRE_ASSET',
    assetId: 'asset-1',
    draftId: 'draft-1',
    sourceUrl: 'https://images.example.test/photo.png',
    originalPageUrl: 'https://example.test/article',
    expected: {
      maxBytes: MAX_ACQUISITION_BYTES,
      allowedMimeTypes: ['image/png'],
    },
    leaseExpiresAt: '2099-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function config(cacheRoot: string, maxAttempts = 2): RadarConfig['assetPromotion'] {
  return {
    enabled: true,
    cacheRoot,
    pollIntervalMs: 1000,
    maxAttempts,
    maxErrorLength: 120,
    uploadTimeoutMs: 1000,
    downloadTimeoutMs: 5000,
    maxDownloadRedirects: 3,
  };
}

function job(value: AssetAcquisitionCommand, attempts = 1, maxAttempts = 2): QueueJob {
  return {
    id: 'job-1',
    queue: 'asset_job',
    kind: ASSET_ACQUISITION_JOB_KIND,
    sourceKey: value.draftId,
    dedupeKey: `asset-acquisition:${value.assetId}:${value.leaseExpiresAt}`,
    payload: {
      command: value,
      successIdempotencyKey: stableAssetIdempotencyKey('success', value),
      failureIdempotencyKey: stableAssetIdempotencyKey('failure', value),
    },
    result: null,
    status: 'RUNNING',
    priority: 0,
    attempts,
    maxAttempts,
    availableAt: '2026-11-27T00:00:00.000Z',
    lockedBy: 'worker-a',
    lockedAt: '2026-11-27T00:00:00.000Z',
    lastError: null,
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z',
  };
}

test('hard-limits acquisition commands to 20 MiB and supported image MIME types', () => {
  assert.throws(
    () =>
      parseAssetAcquisitionCommand(
        command({
          expected: { maxBytes: MAX_ACQUISITION_BYTES + 1, allowedMimeTypes: ['image/png'] },
        }),
      ),
    /expected.maxBytes/,
  );
  assert.throws(
    () =>
      parseAssetAcquisitionCommand({
        ...command(),
        expected: { maxBytes: 1024, allowedMimeTypes: ['image/svg+xml'] },
      }),
    /allowedMimeTypes/,
  );
});

test('downloads, caches, classifies, and completes an authorized image acquisition', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-acquire-'));
  const cacheRoot = join(directory, 'cache');
  mkdirSync(cacheRoot, { recursive: true });
  const requests: SafeHttpGetOptions[] = [];
  const completions: Array<{ assetId: string; payload: unknown; options?: AgentRequestOptions }> =
    [];
  let inferenceRequest: StructuredInferenceRequest | undefined;
  const processor = new AssetAcquisitionProcessor(
    config(cacheRoot),
    {
      async completeAssetAcquisition<T>(
        assetId: string,
        payload: unknown,
        options?: AgentRequestOptions,
      ) {
        completions.push({ assetId, payload, options });
        return { data: { duplicate: false } } as T;
      },
    },
    {
      async get(_url: string, options?: SafeHttpGetOptions): Promise<SafeHttpResponse> {
        requests.push(options ?? {});
        return {
          status: 200,
          headers: { 'content-type': 'text/plain' },
          body: png,
          url: 'https://images.example.test/photo.png',
          remoteAddress: '93.184.216.34',
        };
      },
    },
    {
      async runStructured<T>(request: StructuredInferenceRequest) {
        inferenceRequest = request;
        return {
          data: {
            category: 'EVENT',
            containsPerson: true,
            isLikelyAdvertisement: false,
            isLikelyLogo: false,
            quality: 'HIGH',
            notes: 'Visible event photo only.',
          } as T,
          model: 'qwen3.5:4b',
          elapsedMs: 25,
        };
      },
    },
    () => new Date('2026-11-27T02:00:00.000Z'),
  );
  try {
    const result = await processor.process(job(command()));
    assert.equal(result.acquired, true);
    assert.match(result.localCacheKey ?? '', /^assets\/[a-f0-9]{2}\/[a-f0-9]{64}\.png$/);
    assert.equal(existsSync(resolve(cacheRoot, result.localCacheKey!)), true);
    assert.equal(requests[0].accept, 'image/png');
    assert.equal(requests[0].maxResponseBytes, MAX_ACQUISITION_BYTES);
    assert.equal(requests[0].timeoutMs, 5000);
    assert.equal(inferenceRequest?.allowFallback, false);
    const messages = inferenceRequest?.messages as Array<{ images?: string[] }>;
    assert.equal(messages[1].images?.[0], png.toString('base64'));
    assert.equal(completions.length, 1);
    const completion = completions[0].payload as {
      success: boolean;
      width: number;
      height: number;
      mimeType: string;
      ai: { isRelevant: boolean; confidence: number; model: string; processedAt: string };
    };
    assert.equal(completion.success, true);
    assert.equal(completion.width, 3);
    assert.equal(completion.height, 2);
    assert.equal(completion.mimeType, 'image/png');
    assert.equal(completion.ai.isRelevant, true);
    assert.equal(completion.ai.confidence, 0.85);
    assert.equal(completion.ai.model, 'qwen3.5:4b');
    assert.equal(completion.ai.processedAt, '2026-11-27T02:00:00.000Z');
    assert.match(completions[0].options?.idempotencyKey ?? '', /^asset-acquisition-success:/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('marks advertisements irrelevant without making an authorization claim', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-acquire-ad-'));
  const cacheRoot = join(directory, 'cache');
  mkdirSync(cacheRoot, { recursive: true });
  let completion: Record<string, unknown> | undefined;
  const processor = new AssetAcquisitionProcessor(
    config(cacheRoot),
    {
      async completeAssetAcquisition<T>(_assetId: string, payload: unknown) {
        completion = payload as Record<string, unknown>;
        return {} as T;
      },
    },
    {
      async get(): Promise<SafeHttpResponse> {
        return {
          status: 200,
          headers: {},
          body: png,
          url: command().sourceUrl,
          remoteAddress: '1.1.1.1',
        };
      },
    },
    {
      async runStructured<T>() {
        return {
          data: {
            category: 'ADVERTISEMENT',
            containsPerson: true,
            isLikelyAdvertisement: true,
            isLikelyLogo: false,
            quality: 'MEDIUM',
            notes: 'Licensed advertisement layout.',
          } as T,
          model: 'qwen3.5:4b',
          elapsedMs: 10,
        };
      },
    },
  );
  try {
    await processor.process(job(command()));
    const ai = completion?.ai as Record<string, unknown>;
    assert.equal(ai.isRelevant, false);
    assert.equal(ai.confidence, 0.65);
    assert.equal('authorization' in ai, false);
    assert.equal(ai.notes, 'Image content classified; authorization was not assessed.');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('bounds model provenance to the server contract', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-acquire-model-'));
  const cacheRoot = join(directory, 'cache');
  mkdirSync(cacheRoot, { recursive: true });
  let completion: Record<string, unknown> | undefined;
  const processor = new AssetAcquisitionProcessor(
    config(cacheRoot),
    {
      async completeAssetAcquisition<T>(_assetId: string, payload: unknown) {
        completion = payload as Record<string, unknown>;
        return {} as T;
      },
    },
    {
      async get(): Promise<SafeHttpResponse> {
        return {
          status: 200,
          headers: {},
          body: png,
          url: command().sourceUrl,
          remoteAddress: '1.1.1.1',
        };
      },
    },
    {
      async runStructured<T>() {
        return {
          data: {
            category: 'EVENT',
            containsPerson: true,
            isLikelyAdvertisement: false,
            isLikelyLogo: false,
            quality: 'HIGH',
            notes: '',
          } as T,
          model: 'm'.repeat(200),
          elapsedMs: 10,
        };
      },
    },
  );
  try {
    await processor.process(job(command()));
    const ai = completion?.ai as Record<string, unknown>;
    assert.equal(String(ai.model).length, 120);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects non-200 image responses before cache or AI processing', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-acquire-http-'));
  const cacheRoot = join(directory, 'cache');
  mkdirSync(cacheRoot, { recursive: true });
  let inferences = 0;
  const completions: Array<Record<string, unknown>> = [];
  const processor = new AssetAcquisitionProcessor(
    config(cacheRoot, 1),
    {
      async completeAssetAcquisition<T>(_assetId: string, payload: unknown) {
        completions.push(payload as Record<string, unknown>);
        return {} as T;
      },
    },
    {
      async get(): Promise<SafeHttpResponse> {
        return {
          status: 404,
          headers: {},
          body: png,
          url: command().sourceUrl,
          remoteAddress: '1.1.1.1',
        };
      },
    },
    {
      async runStructured<T>(): Promise<T> {
        inferences += 1;
        throw new Error('must not run');
      },
    } as never,
  );
  try {
    await assert.rejects(() => processor.process(job(command(), 1, 1)), /HTTP 404/);
    assert.equal(inferences, 0);
    assert.equal(completions.length, 1);
    assert.equal(completions[0].success, false);
    assert.equal(existsSync(join(cacheRoot, 'assets')), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('reports only final bounded failures and preserves a cached image after AI failure', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-acquire-failure-'));
  const cacheRoot = join(directory, 'cache');
  mkdirSync(cacheRoot, { recursive: true });
  const completions: Array<Record<string, unknown>> = [];
  const processor = new AssetAcquisitionProcessor(
    config(cacheRoot, 1),
    {
      async completeAssetAcquisition<T>(_assetId: string, payload: unknown) {
        completions.push(payload as Record<string, unknown>);
        return {} as T;
      },
    },
    {
      async get(): Promise<SafeHttpResponse> {
        return {
          status: 200,
          headers: {},
          body: png,
          url: command().sourceUrl,
          remoteAddress: '1.1.1.1',
        };
      },
    },
    {
      async runStructured<T>(): Promise<T> {
        throw new Error(`model failed at ${cacheRoot}\nsecret=do-not-log`);
      },
    } as never,
  );
  try {
    await assert.rejects(() => processor.process(job(command(), 1, 1)), /model failed/);
    assert.equal(completions.length, 1);
    assert.equal(completions[0].success, false);
    const error = String(completions[0].error);
    assert.ok(error.length <= 120);
    assert.doesNotMatch(error, new RegExp(cacheRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(error, /do-not-log/);
    const files = await import('node:fs/promises').then(({ readdir }) =>
      readdir(join(cacheRoot, 'assets'), { recursive: true }),
    );
    assert.ok(files.some((value) => value.endsWith('.png')));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects non-200 responses and expired leases before AI inference', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-acquire-expired-'));
  const cacheRoot = join(directory, 'cache');
  mkdirSync(cacheRoot, { recursive: true });
  let downloads = 0;
  let inferences = 0;
  const completions: Array<Record<string, unknown>> = [];
  const processor = new AssetAcquisitionProcessor(
    config(cacheRoot, 1),
    {
      async completeAssetAcquisition<T>(_assetId: string, payload: unknown) {
        completions.push(payload as Record<string, unknown>);
        return {} as T;
      },
    },
    {
      async get(): Promise<SafeHttpResponse> {
        downloads += 1;
        return {
          status: 404,
          headers: {},
          body: new Uint8Array(),
          url: command().sourceUrl,
          remoteAddress: '1.1.1.1',
        };
      },
    },
    {
      async runStructured<T>(): Promise<T> {
        inferences += 1;
        throw new Error('must not run');
      },
    } as never,
    () => new Date('2026-11-27T02:00:00.000Z'),
  );
  try {
    const expired = command({ leaseExpiresAt: '2026-11-27T01:00:00.000Z' });
    const result = await processor.process(job(expired, 1, 1));
    assert.equal(result.acquired, false);
    assert.equal(downloads, 0);
    assert.equal(inferences, 0);
    assert.equal(completions[0].success, false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
