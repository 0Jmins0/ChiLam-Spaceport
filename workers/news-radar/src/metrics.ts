import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { dirname, resolve } from 'node:path';

import type { RadarConfig } from '#src/config';
import { RadarDatabase } from '#src/database';
import { readMaintenanceHealth, type MaintenanceHealth } from '#src/maintenance';
import { JobQueue } from '#src/queue';
import type { GpuMetrics, QueueDepth } from '#src/types';

export interface GpuMetricsProvider {
  read(): Promise<GpuMetrics>;
}

export interface HealthSnapshot {
  status: 'ok' | 'degraded';
  timestamp: string;
  uptimeSeconds: number;
  database: { writable: boolean };
  ollama: { healthy: boolean; latencyMs: number };
  queues: QueueDepth[];
  gpu: GpuMetrics;
  system: { diskFreeMb: number | null };
  maintenance: MaintenanceHealth;
}

type DiskFreeReader = (databasePath: string) => Promise<number | null>;
type MaintenanceReader = () => Promise<MaintenanceHealth>;

async function defaultDiskFreeReader(databasePath: string): Promise<number | null> {
  if (databasePath === ':memory:') return null;
  try {
    const stats = await statfs(dirname(resolve(databasePath)));
    return Math.max(0, Math.floor((Number(stats.bavail) * Number(stats.bsize)) / 1024 / 1024));
  } catch {
    return null;
  }
}

const unknownMaintenance = (): MaintenanceHealth => ({
  status: 'unknown',
  databaseCheck: 'unknown',
  lastDatabaseCheckAt: null,
  backup: 'unknown',
  lastBackupAt: null,
  lastBackupVerifiedAt: null,
  cleanup: 'unknown',
  lastCleanupAt: null,
});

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
  private readonly diskFreeReader: DiskFreeReader;
  private readonly maintenanceReader: MaintenanceReader;
  private readonly minimumFreeDiskMb: number;
  private readonly pendingAgeWarningSeconds: number;

  constructor(
    database: RadarDatabase,
    queue: JobQueue,
    gpu: GpuMetricsProvider,
    ollamaHealth: () => Promise<boolean>,
    options: {
      maintenance?: RadarConfig['maintenance'];
      diskFreeReader?: DiskFreeReader;
      maintenanceReader?: MaintenanceReader;
    } = {},
  ) {
    this.database = database;
    this.queue = queue;
    this.gpu = gpu;
    this.ollamaHealth = ollamaHealth;
    this.diskFreeReader = options.diskFreeReader ?? defaultDiskFreeReader;
    this.maintenanceReader =
      options.maintenanceReader ??
      (options.maintenance
        ? () => readMaintenanceHealth(options.maintenance!)
        : async () => unknownMaintenance());
    this.minimumFreeDiskMb = options.maintenance?.minimumFreeDiskMb ?? 0;
    this.pendingAgeWarningSeconds =
      options.maintenance?.pendingAgeWarningSeconds ?? Number.POSITIVE_INFINITY;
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
    const [gpu, ollamaHealthy, diskFreeMb, maintenance] = await Promise.all([
      this.gpu.read(),
      ollamaCheck,
      this.diskFreeReader(this.database.path),
      this.maintenanceReader(),
    ]);
    const queues = this.queue.depths();
    const pendingOverdue = queues.some(
      (queue) =>
        queue.oldestPendingAgeSeconds !== null &&
        queue.oldestPendingAgeSeconds > this.pendingAgeWarningSeconds,
    );
    const diskLow = diskFreeMb !== null && diskFreeMb < this.minimumFreeDiskMb;
    return {
      status:
        writable &&
        ollamaHealthy &&
        !pendingOverdue &&
        !diskLow &&
        maintenance.status !== 'degraded'
          ? 'ok'
          : 'degraded',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      database: { writable },
      ollama: { healthy: ollamaHealthy, latencyMs: ollamaLatencyMs },
      queues,
      gpu,
      system: { diskFreeMb },
      maintenance,
    };
  }
}

function prometheus(snapshot: HealthSnapshot): string {
  const lines = [
    '# TYPE news_radar_up gauge',
    `news_radar_up ${snapshot.status === 'ok' ? 1 : 0}`,
    '# TYPE news_radar_ollama_up gauge',
    `news_radar_ollama_up ${snapshot.ollama.healthy ? 1 : 0}`,
    '# TYPE news_radar_disk_free_mib gauge',
    `news_radar_disk_free_mib ${snapshot.system.diskFreeMb ?? 'NaN'}`,
    '# TYPE news_radar_maintenance_ok gauge',
    `news_radar_maintenance_ok ${snapshot.maintenance.status === 'healthy' ? 1 : 0}`,
  ];
  for (const queue of snapshot.queues) {
    lines.push(`news_radar_queue_pending{queue="${queue.queue}"} ${queue.pending}`);
    lines.push(`news_radar_queue_running{queue="${queue.queue}"} ${queue.running}`);
    lines.push(`news_radar_queue_retry{queue="${queue.queue}"} ${queue.retry}`);
    lines.push(`news_radar_queue_dead{queue="${queue.queue}"} ${queue.dead}`);
    lines.push(
      `news_radar_queue_oldest_pending_age_seconds{queue="${queue.queue}"} ${queue.oldestPendingAgeSeconds ?? 'NaN'}`,
    );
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
