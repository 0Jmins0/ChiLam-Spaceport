import assert from 'node:assert/strict';
import test from 'node:test';

import type { RadarConfig } from '#src/config';
import { HeartbeatRuntime } from '#src/heartbeat';
import type { HealthSnapshot } from '#src/metrics';

function config(): Pick<RadarConfig, 'workerId' | 'databasePath' | 'ollama' | 'heartbeat'> {
  return {
    workerId: 'worker-1',
    databasePath: 'D:\\private\\news-radar.sqlite',
    ollama: {
      baseUrl: 'http://127.0.0.1:11434',
      defaultModel: 'qwen3.5:4b',
      fallbackModel: 'qwen3:8b',
      contextTokens: 4096,
      timeoutMs: 120_000,
      maxAttemptsPerModel: 2,
    },
    heartbeat: { enabled: true, intervalMs: 60_000 },
  };
}

test('maps health data to heartbeat-v1 without exposing local paths or credentials', async () => {
  const snapshot: HealthSnapshot = {
    status: 'degraded',
    timestamp: '2026-11-27T08:00:00.000Z',
    uptimeSeconds: 123,
    database: { path: 'D:\\private\\news-radar.sqlite', writable: true },
    ollama: { healthy: false, latencyMs: 42 },
    queues: [
      { queue: 'fetch_job', pending: 2, running: 1, retry: 3, dead: 1 },
      { queue: 'ai_job', pending: 4, running: 0, retry: 5, dead: 2 },
      { queue: 'outbox', pending: 6, running: 0, retry: 7, dead: 3 },
      { queue: 'asset_job', pending: 8, running: 0, retry: 9, dead: 4 },
    ],
    gpu: {
      available: true,
      name: 'RTX Test',
      driverVersion: 'secret-driver-detail',
      memoryTotalMiB: 16_384,
      memoryUsedMiB: 2_048,
      utilizationPercent: 25,
      temperatureCelsius: 50,
    },
  };
  let submitted: unknown;
  const runtime = new HeartbeatRuntime(
    config(),
    {
      async sendHeartbeat<T>(payload: unknown): Promise<T> {
        submitted = payload;
        return { data: { duplicate: false } } as T;
      },
    },
    {
      async snapshot() {
        return snapshot;
      },
    },
    {
      diskFreeReader: async () => 123_456,
      memoryReader: () => 256 * 1024 * 1024,
      workerVersion: '0.1.0-test',
    },
  );

  assert.equal(await runtime.sendOnce(), true);
  const payload = submitted as Record<string, unknown>;
  const serialized = JSON.stringify(payload);
  assert.equal(payload.schemaVersion, 'heartbeat-v1');
  assert.equal(payload.status, 'DEGRADED');
  assert.deepEqual(payload.queues, {
    pending: 5,
    aiPending: 9,
    outboxPending: 13,
    assetPending: 17,
    failed: 10,
  });
  assert.deepEqual(payload.system, {
    uptimeSeconds: 123,
    processRssMb: 256,
    diskFreeMb: 123_456,
  });
  assert.match(serialized, /qwen3\.5:4b/);
  assert.doesNotMatch(serialized, /news-radar\.sqlite|secret-driver-detail|private/i);
});
