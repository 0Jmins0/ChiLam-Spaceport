import assert from 'node:assert/strict';
import test from 'node:test';

import { RadarDatabase } from '#src/database';
import { HealthService, type GpuMetricsProvider } from '#src/metrics';
import { JobQueue } from '#src/queue';

test('reports queue backlog, Ollama health, and GPU metrics', async () => {
  const database = new RadarDatabase(':memory:');
  try {
    database.migrate();
    const queue = new JobQueue(database);
    queue.enqueue('fetch_job', { kind: 'rss', payload: { source: 'a' } });
    const gpu: GpuMetricsProvider = {
      async read() {
        return { available: true, name: 'Test GPU', memoryUsedMiB: 1024, memoryTotalMiB: 8192 };
      },
    };
    const health = new HealthService(database, queue, gpu, async () => true);
    const snapshot = await health.snapshot();
    assert.equal(snapshot.status, 'ok');
    assert.equal(snapshot.queues.find((item) => item.queue === 'fetch_job')?.pending, 1);
    assert.equal(snapshot.gpu.name, 'Test GPU');
    assert.equal(snapshot.database.writable, true);
    assert.equal(
      snapshot.queues.find((item) => item.queue === 'fetch_job')?.oldestPendingAgeSeconds !== null,
      true,
    );
    assert.doesNotMatch(JSON.stringify(snapshot), /news-radar\.sqlite|private/i);
  } finally {
    database.close();
  }
});

test('degrades health for low disk, stale pending work, or failed maintenance', async () => {
  const database = new RadarDatabase(':memory:');
  try {
    database.migrate();
    const queue = new JobQueue(database);
    queue.enqueue('fetch_job', { kind: 'rss', payload: {} }, new Date(Date.now() - 10_000));
    const health = new HealthService(
      database,
      queue,
      {
        async read() {
          return { available: false };
        },
      },
      async () => true,
      {
        maintenance: {
          backupDirectory: './unused',
          successfulQueueRetentionDays: 30,
          metricsRetentionDays: 30,
          deadLetterRetentionDays: 90,
          backupRetentionDays: 30,
          backupOverdueHours: 48,
          minimumFreeDiskMb: 2_048,
          pendingAgeWarningSeconds: 5,
        },
        diskFreeReader: async () => 1_024,
        maintenanceReader: async () => ({
          status: 'degraded',
          databaseCheck: 'failed',
          lastDatabaseCheckAt: null,
          backup: 'overdue',
          lastBackupAt: null,
          lastBackupVerifiedAt: null,
          cleanup: 'unknown',
          lastCleanupAt: null,
        }),
      },
    );
    const snapshot = await health.snapshot();
    assert.equal(snapshot.status, 'degraded');
    assert.equal(snapshot.system.diskFreeMb, 1_024);
    assert.equal(snapshot.maintenance.backup, 'overdue');
  } finally {
    database.close();
  }
});
