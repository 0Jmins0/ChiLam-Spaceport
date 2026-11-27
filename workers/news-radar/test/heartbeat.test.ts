import assert from 'node:assert/strict';
import test from 'node:test';

import type { RadarConfig } from '#src/config';
import { HeartbeatRuntime } from '#src/heartbeat';
import type { HealthSnapshot } from '#src/metrics';
import type { OllamaReadinessStatus } from '#src/ollama-readiness';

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

function readiness(overrides: Partial<OllamaReadinessStatus> = {}): OllamaReadinessStatus {
  return {
    ready: true,
    serviceHealthy: true,
    installedModels: ['qwen3.5:4b', 'qwen3:8b'],
    defaultModelAvailable: true,
    fallbackModelAvailable: true,
    activeModel: 'qwen3.5:4b',
    missingModels: [],
    error: null,
    checkedAt: '2026-11-27T08:00:00.000Z',
    nextCheckAt: '2026-11-27T08:00:30.000Z',
    failureCount: 0,
    ...overrides,
  };
}

test('maps health data to heartbeat-v1 without exposing local paths or credentials', async () => {
  const snapshot: HealthSnapshot = {
    status: 'degraded',
    timestamp: '2026-11-27T08:00:00.000Z',
    uptimeSeconds: 123,
    database: { writable: true },
    ollama: { healthy: false, latencyMs: 42 },
    queues: [
      {
        queue: 'fetch_job',
        pending: 2,
        running: 1,
        retry: 3,
        dead: 1,
        oldestPendingAgeSeconds: 120,
      },
      { queue: 'ai_job', pending: 4, running: 0, retry: 5, dead: 2, oldestPendingAgeSeconds: 240 },
      { queue: 'outbox', pending: 6, running: 0, retry: 7, dead: 3, oldestPendingAgeSeconds: 360 },
      {
        queue: 'asset_job',
        pending: 8,
        running: 0,
        retry: 9,
        dead: 4,
        oldestPendingAgeSeconds: 480,
      },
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
    system: { diskFreeMb: 123_456 },
    maintenance: {
      status: 'degraded',
      databaseCheck: 'ok',
      lastDatabaseCheckAt: '2026-11-27T07:00:00.000Z',
      backup: 'overdue',
      lastBackupAt: '2026-11-25T00:00:00.000Z',
      lastBackupVerifiedAt: '2026-11-25T00:00:01.000Z',
      cleanup: 'planned',
      lastCleanupAt: '2026-11-27T06:00:00.000Z',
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
      readinessReader: () => readiness({ ready: false, activeModel: null }),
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
  assert.deepEqual(payload.ollama, { healthy: false, model: null, latencyMs: 42 });
  assert.equal(payload.lastError, 'maintenance=overdue/ok;oldest_pending_age_seconds=480');
  assert.doesNotMatch(serialized, /qwen3\.5:4b/);
  assert.doesNotMatch(serialized, /news-radar\.sqlite|secret-driver-detail|private/i);
});

test('reports the active model only after readiness confirms the default model', async () => {
  const snapshot: HealthSnapshot = {
    status: 'ok',
    timestamp: '2026-11-27T08:00:00.000Z',
    uptimeSeconds: 1,
    database: { writable: true },
    ollama: { healthy: true, latencyMs: 5 },
    queues: [],
    gpu: { available: false },
    system: { diskFreeMb: null },
    maintenance: {
      status: 'healthy',
      databaseCheck: 'ok',
      lastDatabaseCheckAt: '2026-11-27T07:00:00.000Z',
      backup: 'ok',
      lastBackupAt: '2026-11-27T07:00:00.000Z',
      lastBackupVerifiedAt: '2026-11-27T07:00:01.000Z',
      cleanup: 'unknown',
      lastCleanupAt: null,
    },
  };
  const runtime = new HeartbeatRuntime(
    config(),
    {
      async sendHeartbeat<T>(): Promise<T> {
        return { data: { duplicate: false } } as T;
      },
    },
    {
      async snapshot() {
        return snapshot;
      },
    },
    { readinessReader: () => readiness() },
  );

  const payload = await runtime.buildPayload();

  assert.equal(payload.status, 'HEALTHY');
  assert.deepEqual(payload.ollama, {
    healthy: true,
    model: 'qwen3.5:4b',
    latencyMs: 5,
  });
});
