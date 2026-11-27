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
  } finally {
    database.close();
  }
});
