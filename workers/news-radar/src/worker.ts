import type { Server } from 'node:http';

import { AgentClient } from '#src/agent-client';
import type { RadarConfig } from '#src/config';
import { RadarDatabase } from '#src/database';
import {
  HealthService,
  MetricRecorder,
  NvidiaSmiGpuMetricsProvider,
  startMetricsServer,
} from '#src/metrics';
import { OllamaProvider } from '#src/ollama';
import type { JsonSchema } from '#src/json-schema';
import { JobQueue } from '#src/queue';
import { RSS_AI_JOB_KIND } from '#src/rss-atom';
import { RssAiOrchestrator } from '#src/rss-ai';
import type { OllamaMessage } from '#src/ollama';
import type { OllamaReadinessStatus } from '#src/ollama-readiness';
import type { QueueJob, QueueName } from '#src/types';

export interface AiJobPayload {
  messages: OllamaMessage[];
  schema: JsonSchema;
  model?: string;
  allowFallback?: boolean;
  temperature?: number;
}

export interface OutboxJobPayload {
  submission: unknown;
  idempotencyKey: string;
}

export type JobProcessor = (job: QueueJob) => Promise<unknown>;

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export class NewsRadarWorker {
  private readonly processors = new Map<QueueName, JobProcessor>();
  private readonly metrics: MetricRecorder;
  private stopping = false;
  private metricsServer: Server | null = null;
  private loops: Promise<void>[] = [];
  private lastReadinessReport: string | null = null;
  readonly config: RadarConfig;
  readonly database: RadarDatabase;
  readonly queue: JobQueue;
  readonly ollama: OllamaProvider;
  readonly agent: AgentClient;
  readonly health: HealthService;

  constructor(
    config: RadarConfig,
    database: RadarDatabase,
    queue: JobQueue,
    ollama: OllamaProvider,
    agent: AgentClient,
  ) {
    this.config = config;
    this.database = database;
    this.queue = queue;
    this.ollama = ollama;
    this.agent = agent;
    this.metrics = new MetricRecorder(database);
    this.health = new HealthService(
      this.database,
      this.queue,
      new NvidiaSmiGpuMetricsProvider(),
      () => this.ollama.isHealthy(),
      { maintenance: this.config.maintenance },
    );
    const rssAi = new RssAiOrchestrator(ollama, queue);
    this.registerProcessor('ai_job', async (job) => {
      if (job.kind === RSS_AI_JOB_KIND) return rssAi.process(job);
      const payload = job.payload as AiJobPayload;
      return this.ollama.runStructured({
        messages: payload.messages,
        schema: payload.schema,
        model: payload.model,
        allowFallback: payload.allowFallback,
        temperature: payload.temperature,
      });
    });
    this.registerProcessor('outbox', async (job) => {
      const payload = job.payload as OutboxJobPayload;
      return this.agent.submit(payload.submission, { idempotencyKey: payload.idempotencyKey });
    });
  }

  registerProcessor(queue: QueueName, processor: JobProcessor): void {
    this.processors.set(queue, processor);
  }

  async start(): Promise<void> {
    for (const queue of this.processors.keys()) {
      this.queue.recoverStale(queue, this.config.leaseTimeoutMs);
    }
    this.metricsServer = await startMetricsServer(this.health, this.config.metrics);
    this.loops = [...this.processors.entries()].map(([queue, processor]) =>
      this.runLoop(queue, processor),
    );
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.allSettled(this.loops);
    if (this.metricsServer) {
      await new Promise<void>((resolve, reject) =>
        this.metricsServer!.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }

  async runOnce(queue: QueueName, processor = this.processors.get(queue)): Promise<boolean> {
    if (!processor) return false;
    if (queue === 'ai_job') {
      const readiness = await this.ollama.checkReadiness();
      this.reportReadiness(readiness);
      if (!readiness.ready) return false;
    }
    const job = this.queue.claim(queue, this.config.workerId);
    if (!job) return false;
    const startedAt = performance.now();
    try {
      const result = await processor(job);
      this.queue.complete(queue, job.id, this.config.workerId, result);
      this.metrics.record('job_duration_ms', performance.now() - startedAt, {
        unit: 'ms',
        labels: { queue, kind: job.kind, outcome: 'success' },
      });
    } catch (error) {
      const retryDelayMs = Math.min(60_000, 1000 * 2 ** Math.max(0, job.attempts - 1));
      const outcome = this.queue.fail(queue, job.id, this.config.workerId, error, retryDelayMs);
      this.metrics.record('job_duration_ms', performance.now() - startedAt, {
        unit: 'ms',
        labels: { queue, kind: job.kind, outcome: outcome.toLowerCase() },
      });
    }
    return true;
  }

  private reportReadiness(readiness: OllamaReadinessStatus): void {
    const signature = JSON.stringify({
      serviceHealthy: readiness.serviceHealthy,
      defaultModelAvailable: readiness.defaultModelAvailable,
      fallbackModelAvailable: readiness.fallbackModelAvailable,
      missingModels: readiness.missingModels,
      error: readiness.error,
    });
    if (signature === this.lastReadinessReport) return;
    this.lastReadinessReport = signature;
    const event = JSON.stringify({
      event: 'ollama_readiness',
      ready: readiness.ready,
      serviceHealthy: readiness.serviceHealthy,
      defaultModelAvailable: readiness.defaultModelAvailable,
      fallbackModelAvailable: readiness.fallbackModelAvailable,
      activeModel: readiness.activeModel,
      missingModels: readiness.missingModels,
      nextCheckAt: readiness.nextCheckAt,
      error: readiness.error,
    });
    if (readiness.ready && readiness.fallbackModelAvailable) console.info(event);
    else console.warn(event);
  }

  private async runLoop(queue: QueueName, processor: JobProcessor): Promise<void> {
    while (!this.stopping) {
      const processed = await this.runOnce(queue, processor);
      if (!processed) await sleep(this.config.pollIntervalMs);
    }
  }
}
