import assert from 'node:assert/strict';
import test from 'node:test';

import type { AgentClient } from '#src/agent-client';
import type { RadarConfig } from '#src/config';
import { RadarDatabase } from '#src/database';
import { OllamaProvider } from '#src/ollama';
import { JobQueue } from '#src/queue';
import { NewsRadarWorker } from '#src/worker';

function config(): RadarConfig {
  return {
    databasePath: ':memory:',
    workerId: 'readiness-worker',
    pollIntervalMs: 10,
    leaseTimeoutMs: 60_000,
    metrics: { host: '127.0.0.1', port: 19_999 },
    ollama: {
      baseUrl: 'http://127.0.0.1:11434',
      defaultModel: 'qwen3.5:4b',
      fallbackModel: 'qwen3:8b',
      contextTokens: 4096,
      timeoutMs: 1_000,
      maxAttemptsPerModel: 1,
    },
    aiProvider: { mode: 'OLLAMA', cloud: { enabled: false } },
    agent: {
      baseUrl: 'https://example.test',
      ingestPath: '/api/agent/ingest',
      configPath: '/api/agent/v1/config',
      heartbeatPath: '/api/agent/v1/heartbeat',
      commandsPath: '/api/agent/v1/commands',
      assetCompletePathTemplate: '/api/agent/v1/assets/{id}/complete',
      assetAcquirePathTemplate: '/api/agent/v1/assets/{id}/acquire',
      keyId: 'test-key',
      secretEnv: 'TEST_AGENT_SECRET',
      timeoutMs: 1_000,
    },
    feeds: {
      lookbackDays: 7,
      schedulerIntervalMs: 30_000,
      maxRedirects: 3,
      maxResponseBytes: 1_000_000,
      userAgent: 'test',
      sources: [],
    },
    remoteConfig: { enabled: false, refreshIntervalMs: 300_000 },
    heartbeat: { enabled: false, intervalMs: 60_000 },
    maintenance: {
      backupDirectory: './test-backups',
      successfulQueueRetentionDays: 30,
      metricsRetentionDays: 30,
      deadLetterRetentionDays: 90,
      backupRetentionDays: 30,
      backupOverdueHours: 48,
      minimumFreeDiskMb: 2_048,
      pendingAgeWarningSeconds: 3_600,
    },
    assetPromotion: {
      enabled: false,
      cacheRoot: './test-cache',
      pollIntervalMs: 5_000,
      maxAttempts: 5,
      maxErrorLength: 1_000,
      uploadTimeoutMs: 120_000,
      downloadTimeoutMs: 60_000,
      maxDownloadRedirects: 3,
    },
  };
}

test('does not claim ai jobs before the default model is ready while other queues continue', async () => {
  const database = new RadarDatabase(':memory:');
  database.migrate();
  try {
    const queue = new JobQueue(database);
    let defaultInstalled = false;
    let tagRequests = 0;
    const fetchMock = (async (input: URL | RequestInfo) => {
      const url =
        input instanceof URL ? input : new URL(input instanceof Request ? input.url : input);
      if (url.pathname === '/api/tags') {
        tagRequests += 1;
        return new Response(
          JSON.stringify({ models: defaultInstalled ? [{ name: 'qwen3.5:4b' }] : [] }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          model: 'qwen3.5:4b',
          message: { content: JSON.stringify({ accepted: true }) },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const ollama = new OllamaProvider(config().ollama, fetchMock);
    const submissions: unknown[] = [];
    const agent = {
      async submit(payload: unknown) {
        submissions.push(payload);
        return { data: { duplicate: false } };
      },
    } as unknown as AgentClient;
    const worker = new NewsRadarWorker(config(), database, queue, ollama, agent);
    let fetchJobs = 0;
    worker.registerProcessor('fetch_job', async () => {
      fetchJobs += 1;
    });

    const aiJobId = queue.enqueue('ai_job', {
      kind: 'test-ai',
      payload: {
        messages: [{ role: 'user', content: 'classify' }],
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['accepted'],
          properties: { accepted: { type: 'boolean' } },
        },
      },
    });
    queue.enqueue('fetch_job', { kind: 'test-fetch', payload: {} });
    queue.enqueue('outbox', {
      kind: 'test-outbox',
      payload: { submission: { title: 'draft' }, idempotencyKey: 'draft-1' },
    });

    assert.equal(await worker.runOnce('ai_job'), false);
    assert.equal(await worker.runOnce('ai_job'), false);
    const blocked = database.connection
      .prepare('SELECT status, attempts FROM ai_job WHERE id = ?')
      .get(aiJobId) as { status: string; attempts: number };
    assert.equal(blocked.status, 'PENDING');
    assert.equal(blocked.attempts, 0);
    assert.equal(tagRequests, 1);

    assert.equal(await worker.runOnce('fetch_job'), true);
    assert.equal(await worker.runOnce('outbox'), true);
    assert.equal(fetchJobs, 1);
    assert.deepEqual(submissions, [{ title: 'draft' }]);

    defaultInstalled = true;
    const recovered = await ollama.checkReadiness({ force: true });
    assert.equal(recovered.ready, true);
    assert.equal(recovered.fallbackModelAvailable, false);
    assert.equal(await worker.runOnce('ai_job'), true);
    const completed = database.connection
      .prepare('SELECT status, attempts FROM ai_job WHERE id = ?')
      .get(aiJobId) as { status: string; attempts: number };
    assert.equal(completed.status, 'SUCCEEDED');
    assert.equal(completed.attempts, 1);
  } finally {
    database.close();
  }
});
