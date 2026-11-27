import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';

import { RadarDatabase } from '#src/database';
import { JobQueue } from '#src/queue';
import type { GpuMetrics, QueueDepth } from '#src/types';

export interface GpuMetricsProvider {
  read(): Promise<GpuMetrics>;
}

export interface HealthSnapshot {
  status: 'ok' | 'degraded';
  timestamp: string;
  uptimeSeconds: number;
  database: { path: string; writable: boolean };
  ollama: { healthy: boolean; latencyMs: number };
  queues: QueueDepth[];
  gpu: GpuMetrics;
}

export class NvidiaSmiGpuMetricsProvider implements GpuMetricsProvider {
  async read(): Promise<GpuMetrics> {
    const fields = [
      'name',
      'driver_version',
      'utilization.gpu',
      'memory.used',
      'memory.total',
      'temperature.gpu',
    ].join(',');
    return new Promise((resolve) => {
      execFile(
        'nvidia-smi',
        [`--query-gpu=${fields}`, '--format=csv,noheader,nounits'],
        { timeout: 5000, windowsHide: true },
        (error, stdout) => {
          if (error) {
            resolve({ available: false, error: error.message });
            return;
          }
          const line = stdout.trim().split(/\r?\n/, 1)[0];
          const values = line?.split(',').map((value) => value.trim());
          if (!values || values.length < 6) {
            resolve({ available: false, error: 'Unexpected nvidia-smi output' });
            return;
          }
          resolve({
            available: true,
            name: values[0],
            driverVersion: values[1],
            utilizationPercent: Number(values[2]),
            memoryUsedMiB: Number(values[3]),
            memoryTotalMiB: Number(values[4]),
            temperatureCelsius: Number(values[5]),
          });
        },
      );
    });
  }
}

export class MetricRecorder {
  private readonly database: RadarDatabase;

  constructor(database: RadarDatabase) {
    this.database = database;
  }

  record(
    name: string,
    value: number,
    options: { runId?: string; unit?: string; labels?: unknown } = {},
  ): void {
    this.database.connection
      .prepare(
        `INSERT INTO run_metric (run_id, name, value, unit, labels_json, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        options.runId ?? null,
        name,
        value,
        options.unit ?? null,
        JSON.stringify(options.labels ?? {}),
        new Date().toISOString(),
      );
  }
}

export class HealthService {
  private readonly startedAt = Date.now();
  private readonly database: RadarDatabase;
  private readonly queue: JobQueue;
  private readonly gpu: GpuMetricsProvider;
  private readonly ollamaHealth: () => Promise<boolean>;

  constructor(
    database: RadarDatabase,
    queue: JobQueue,
    gpu: GpuMetricsProvider,
    ollamaHealth: () => Promise<boolean>,
  ) {
    this.database = database;
    this.queue = queue;
    this.gpu = gpu;
    this.ollamaHealth = ollamaHealth;
  }

  async snapshot(): Promise<HealthSnapshot> {
    let writable = true;
    try {
      this.database.connection.exec(
        'CREATE TEMP TABLE IF NOT EXISTS health_probe (value INTEGER);',
      );
    } catch {
      writable = false;
    }
    let ollamaLatencyMs = 0;
    const ollamaCheck = (async () => {
      const startedAt = performance.now();
      const healthy = await this.ollamaHealth();
      ollamaLatencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      return healthy;
    })();
    const [gpu, ollamaHealthy] = await Promise.all([this.gpu.read(), ollamaCheck]);
    return {
      status: writable && ollamaHealthy ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      database: { path: this.database.path, writable },
      ollama: { healthy: ollamaHealthy, latencyMs: ollamaLatencyMs },
      queues: this.queue.depths(),
      gpu,
    };
  }
}

function prometheus(snapshot: HealthSnapshot): string {
  const lines = [
    '# TYPE news_radar_up gauge',
    `news_radar_up ${snapshot.status === 'ok' ? 1 : 0}`,
    '# TYPE news_radar_ollama_up gauge',
    `news_radar_ollama_up ${snapshot.ollama.healthy ? 1 : 0}`,
  ];
  for (const queue of snapshot.queues) {
    lines.push(`news_radar_queue_pending{queue="${queue.queue}"} ${queue.pending}`);
    lines.push(`news_radar_queue_running{queue="${queue.queue}"} ${queue.running}`);
    lines.push(`news_radar_queue_retry{queue="${queue.queue}"} ${queue.retry}`);
    lines.push(`news_radar_queue_dead{queue="${queue.queue}"} ${queue.dead}`);
  }
  if (snapshot.gpu.available) {
    lines.push(`news_radar_gpu_utilization_percent ${snapshot.gpu.utilizationPercent ?? 0}`);
    lines.push(`news_radar_gpu_memory_used_mib ${snapshot.gpu.memoryUsedMiB ?? 0}`);
    lines.push(`news_radar_gpu_memory_total_mib ${snapshot.gpu.memoryTotalMiB ?? 0}`);
    lines.push(`news_radar_gpu_temperature_celsius ${snapshot.gpu.temperatureCelsius ?? 0}`);
  }
  return `${lines.join('\n')}\n`;
}

export function startMetricsServer(
  health: HealthService,
  options: { host: string; port: number },
): Promise<Server> {
  if (!['127.0.0.1', 'localhost'].includes(options.host)) {
    throw new Error('Metrics server must bind to loopback');
  }
  const server = createServer(async (request, response) => {
    if (request.method !== 'GET' || !['/health', '/metrics'].includes(request.url ?? '')) {
      response.writeHead(404).end('Not found');
      return;
    }
    try {
      const snapshot = await health.snapshot();
      if (request.url === '/metrics') {
        response
          .writeHead(200, { 'content-type': 'text/plain; version=0.0.4' })
          .end(prometheus(snapshot));
      } else {
        response
          .writeHead(snapshot.status === 'ok' ? 200 : 503, { 'content-type': 'application/json' })
          .end(JSON.stringify(snapshot));
      }
    } catch (error) {
      response.writeHead(500, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => resolve(server));
  });
}
