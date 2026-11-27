import type { AgentClient } from '#src/agent-client';
import type { RadarConfig } from '#src/config';
import type { HealthService, HealthSnapshot } from '#src/metrics';
import { getCachedOllamaReadiness } from '#src/ollama';
import type { OllamaReadinessStatus } from '#src/ollama-readiness';

export interface HeartbeatPayload {
  schemaVersion: 'heartbeat-v1';
  workerId: string;
  workerVersion: string | null;
  status: 'HEALTHY' | 'DEGRADED';
  reportedAt: string;
  ollama: { healthy: boolean; model: string | null; latencyMs: number | null };
  gpu: {
    available: boolean;
    name: string | null;
    memoryTotalMb: number | null;
    memoryUsedMb: number | null;
    utilizationPercent: number | null;
    temperatureC: number | null;
  };
  queues: {
    pending: number;
    aiPending: number;
    outboxPending: number;
    assetPending: number;
    failed: number;
  };
  system: { uptimeSeconds: number; processRssMb: number | null; diskFreeMb: number | null };
  lastError: string | null;
}

type DiskFreeReader = (databasePath: string) => Promise<number | null>;
type ReadinessReader = (
  config: Pick<RadarConfig['ollama'], 'baseUrl' | 'defaultModel' | 'fallbackModel'>,
) => OllamaReadinessStatus | null;

function queuePending(snapshot: HealthSnapshot, queue: string): number {
  const depth = snapshot.queues.find((item) => item.queue === queue);
  return (depth?.pending ?? 0) + (depth?.retry ?? 0);
}

function boundedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1?[redacted]')
    .replace(/\b(?:secret|token|authorization|signature)=?[^\s,;]*/gi, '[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 500);
}

export class HeartbeatRuntime {
  private readonly config: Pick<RadarConfig, 'workerId' | 'databasePath' | 'ollama' | 'heartbeat'>;
  private readonly agent: Pick<AgentClient, 'sendHeartbeat'>;
  private readonly health: Pick<HealthService, 'snapshot'>;
  private readonly diskFreeReader: DiskFreeReader;
  private readonly memoryReader: () => number;
  private readonly workerVersion: string | null;
  private readonly readinessReader: ReadinessReader;
  private timer: NodeJS.Timeout | null = null;
  private lastError: string | null = null;
  private sending: Promise<boolean> | null = null;

  constructor(
    config: Pick<RadarConfig, 'workerId' | 'databasePath' | 'ollama' | 'heartbeat'>,
    agent: Pick<AgentClient, 'sendHeartbeat'>,
    health: Pick<HealthService, 'snapshot'>,
    options: {
      diskFreeReader?: DiskFreeReader;
      memoryReader?: () => number;
      workerVersion?: string | null;
      readinessReader?: ReadinessReader;
    } = {},
  ) {
    this.config = config;
    this.agent = agent;
    this.health = health;
    this.diskFreeReader = options.diskFreeReader ?? (async () => null);
    this.memoryReader = options.memoryReader ?? (() => process.memoryUsage().rss);
    this.workerVersion = options.workerVersion ?? '0.1.0';
    this.readinessReader = options.readinessReader ?? getCachedOllamaReadiness;
  }

  async start(): Promise<void> {
    if (!this.config.heartbeat.enabled) return;
    await this.sendOnce();
    this.timer = setInterval(() => void this.sendOnce(), this.config.heartbeat.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async buildPayload(): Promise<HeartbeatPayload> {
    const snapshot = await this.health.snapshot();
    const overrideDiskFreeMb = await this.diskFreeReader(this.config.databasePath);
    const diskFreeMb = overrideDiskFreeMb ?? snapshot.system.diskFreeMb;
    const processRss = this.memoryReader();
    const readiness = this.readinessReader(this.config.ollama);
    const ollamaReady = snapshot.ollama.healthy && readiness?.ready === true;
    return {
      schemaVersion: 'heartbeat-v1',
      workerId: this.config.workerId,
      workerVersion: this.workerVersion,
      status: snapshot.status === 'ok' && ollamaReady ? 'HEALTHY' : 'DEGRADED',
      reportedAt: snapshot.timestamp,
      ollama: {
        healthy: ollamaReady,
        model: ollamaReady ? readiness.activeModel : null,
        latencyMs: Number.isFinite(snapshot.ollama.latencyMs) ? snapshot.ollama.latencyMs : null,
      },
      gpu: {
        available: snapshot.gpu.available,
        name: snapshot.gpu.name ?? null,
        memoryTotalMb: snapshot.gpu.memoryTotalMiB ?? null,
        memoryUsedMb: snapshot.gpu.memoryUsedMiB ?? null,
        utilizationPercent: snapshot.gpu.utilizationPercent ?? null,
        temperatureC: snapshot.gpu.temperatureCelsius ?? null,
      },
      queues: {
        pending: queuePending(snapshot, 'fetch_job'),
        aiPending: queuePending(snapshot, 'ai_job'),
        outboxPending: queuePending(snapshot, 'outbox'),
        assetPending: queuePending(snapshot, 'asset_job'),
        failed: snapshot.queues.reduce((total, item) => total + item.dead, 0),
      },
      system: {
        uptimeSeconds: snapshot.uptimeSeconds,
        processRssMb: Number.isFinite(processRss)
          ? Math.max(0, Math.round(processRss / 1024 / 1024))
          : null,
        diskFreeMb,
      },
      lastError: this.lastError ?? operationalAlert(snapshot),
    };
  }

  async sendOnce(): Promise<boolean> {
    if (this.sending) return this.sending;
    this.sending = this.performSend();
    try {
      return await this.sending;
    } finally {
      this.sending = null;
    }
  }

  private async performSend(): Promise<boolean> {
    try {
      const payload = await this.buildPayload();
      await this.agent.sendHeartbeat(payload);
      this.lastError = null;
      return true;
    } catch (error) {
      this.lastError = boundedError(error);
      console.error(JSON.stringify({ event: 'heartbeat_failed', error: this.lastError }));
      return false;
    }
  }
}

function operationalAlert(snapshot: HealthSnapshot): string | null {
  const oldestPendingAgeSeconds = snapshot.queues.reduce<number | null>((oldest, queue) => {
    if (queue.oldestPendingAgeSeconds === null) return oldest;
    return oldest === null
      ? queue.oldestPendingAgeSeconds
      : Math.max(oldest, queue.oldestPendingAgeSeconds);
  }, null);
  const alerts: string[] = [];
  if (snapshot.maintenance.status === 'degraded') {
    alerts.push(`maintenance=${snapshot.maintenance.backup}/${snapshot.maintenance.databaseCheck}`);
  }
  if (snapshot.status === 'degraded' && oldestPendingAgeSeconds !== null) {
    alerts.push(`oldest_pending_age_seconds=${oldestPendingAgeSeconds}`);
  }
  return alerts.length ? alerts.join(';').slice(0, 500) : null;
}
