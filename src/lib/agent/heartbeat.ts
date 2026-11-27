import { AgentHeartbeatStatus, Prisma } from '@/generated/prisma/client';

const MAX_COUNTER = 1_000_000;
const MAX_MEMORY_MB = 4_000_000;
const MAX_DISK_MB = 100_000_000;
const MAX_UPTIME_SECONDS = 10 * 365 * 24 * 60 * 60;

export interface AgentHeartbeatInput {
  schemaVersion: 'heartbeat-v1';
  workerId: string;
  workerVersion: string | null;
  status: AgentHeartbeatStatus;
  reportedAt: Date;
  ollama: {
    healthy: boolean;
    model: string | null;
    latencyMs: number | null;
  };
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
  system: {
    uptimeSeconds: number;
    processRssMb: number | null;
    diskFreeMb: number | null;
  };
  lastError: string | null;
}

export class AgentHeartbeatError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

function invalid(message: string): never {
  throw new AgentHeartbeatError('SCHEMA_VALIDATION_FAILED', message);
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalid(`${path} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: string[], path: string) {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) invalid(`${path} contains unsupported fields: ${unknown.join(', ')}`);
}

function text(value: unknown, path: string, maxLength: number): string;
function text(value: unknown, path: string, maxLength: number, nullable: true): string | null;
function text(value: unknown, path: string, maxLength: number, nullable = false) {
  if (nullable && (value === null || value === undefined || value === '')) return null;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    invalid(`${path} must contain 1-${maxLength} characters`);
  }
  return value.trim();
}

function integer(value: unknown, path: string, max: number): number;
function integer(value: unknown, path: string, max: number, nullable: true): number | null;
function integer(value: unknown, path: string, max: number, nullable = false) {
  if (nullable && (value === null || value === undefined)) return null;
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > max) {
    invalid(`${path} must be an integer between 0 and ${max}`);
  }
  return value as number;
}

function numberInRange(value: unknown, path: string, min: number, max: number, nullable = false) {
  if (nullable && (value === null || value === undefined)) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    invalid(`${path} must be a number between ${min} and ${max}`);
  }
  return value;
}

function boolean(value: unknown, path: string) {
  if (typeof value !== 'boolean') invalid(`${path} must be a boolean`);
  return value;
}

export function validateAgentHeartbeat(value: unknown): AgentHeartbeatInput {
  const root = object(value, 'heartbeat');
  exactKeys(
    root,
    [
      'schemaVersion',
      'workerId',
      'workerVersion',
      'status',
      'reportedAt',
      'ollama',
      'gpu',
      'queues',
      'system',
      'lastError',
    ],
    'heartbeat',
  );
  if (root.schemaVersion !== 'heartbeat-v1') invalid('schemaVersion must be heartbeat-v1');
  const workerId = text(root.workerId, 'workerId', 120);
  if (!/^[A-Za-z0-9._:-]+$/.test(workerId)) invalid('workerId contains invalid characters');
  const reportedAtText = text(root.reportedAt, 'reportedAt', 64);
  const reportedAt = new Date(reportedAtText);
  if (Number.isNaN(reportedAt.getTime())) invalid('reportedAt must be an ISO timestamp');
  if (Math.abs(Date.now() - reportedAt.getTime()) > 10 * 60 * 1000) {
    invalid('reportedAt must be within 10 minutes of server time');
  }
  if (root.status !== 'HEALTHY' && root.status !== 'DEGRADED') {
    invalid('status must be HEALTHY or DEGRADED');
  }

  const ollama = object(root.ollama, 'ollama');
  exactKeys(ollama, ['healthy', 'model', 'latencyMs'], 'ollama');
  const gpu = object(root.gpu, 'gpu');
  exactKeys(
    gpu,
    ['available', 'name', 'memoryTotalMb', 'memoryUsedMb', 'utilizationPercent', 'temperatureC'],
    'gpu',
  );
  const queues = object(root.queues, 'queues');
  exactKeys(queues, ['pending', 'aiPending', 'outboxPending', 'assetPending', 'failed'], 'queues');
  const system = object(root.system, 'system');
  exactKeys(system, ['uptimeSeconds', 'processRssMb', 'diskFreeMb'], 'system');

  return {
    schemaVersion: 'heartbeat-v1',
    workerId,
    workerVersion: text(root.workerVersion, 'workerVersion', 64, true),
    status: root.status as AgentHeartbeatStatus,
    reportedAt,
    ollama: {
      healthy: boolean(ollama.healthy, 'ollama.healthy'),
      model: text(ollama.model, 'ollama.model', 120, true),
      latencyMs: integer(ollama.latencyMs, 'ollama.latencyMs', 600_000, true),
    },
    gpu: {
      available: boolean(gpu.available, 'gpu.available'),
      name: text(gpu.name, 'gpu.name', 120, true),
      memoryTotalMb: integer(gpu.memoryTotalMb, 'gpu.memoryTotalMb', MAX_MEMORY_MB, true),
      memoryUsedMb: integer(gpu.memoryUsedMb, 'gpu.memoryUsedMb', MAX_MEMORY_MB, true),
      utilizationPercent: numberInRange(
        gpu.utilizationPercent,
        'gpu.utilizationPercent',
        0,
        100,
        true,
      ),
      temperatureC: numberInRange(gpu.temperatureC, 'gpu.temperatureC', -50, 150, true),
    },
    queues: {
      pending: integer(queues.pending, 'queues.pending', MAX_COUNTER),
      aiPending: integer(queues.aiPending, 'queues.aiPending', MAX_COUNTER),
      outboxPending: integer(queues.outboxPending, 'queues.outboxPending', MAX_COUNTER),
      assetPending: integer(queues.assetPending, 'queues.assetPending', MAX_COUNTER),
      failed: integer(queues.failed, 'queues.failed', MAX_COUNTER),
    },
    system: {
      uptimeSeconds: integer(system.uptimeSeconds, 'system.uptimeSeconds', MAX_UPTIME_SECONDS),
      processRssMb: integer(system.processRssMb, 'system.processRssMb', MAX_MEMORY_MB, true),
      diskFreeMb: integer(system.diskFreeMb, 'system.diskFreeMb', MAX_DISK_MB, true),
    },
    lastError: text(root.lastError, 'lastError', 1000, true),
  };
}

export async function saveAgentHeartbeat(credentialId: string, input: AgentHeartbeatInput) {
  const { prisma } = await import('@/lib/db');
  const metrics = {
    schemaVersion: input.schemaVersion,
    ollama: input.ollama,
    gpu: input.gpu,
    queues: input.queues,
    system: input.system,
    lastError: input.lastError,
  } satisfies Prisma.InputJsonValue;
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const heartbeat = await tx.agentHeartbeat.upsert({
      where: { credentialId },
      create: {
        credentialId,
        workerId: input.workerId,
        workerVersion: input.workerVersion,
        status: input.status,
        ollamaHealthy: input.ollama.healthy,
        ollamaModel: input.ollama.model,
        metrics,
        reportedAt: input.reportedAt,
        receivedAt: now,
      },
      update: {
        workerId: input.workerId,
        workerVersion: input.workerVersion,
        status: input.status,
        ollamaHealthy: input.ollama.healthy,
        ollamaModel: input.ollama.model,
        metrics,
        reportedAt: input.reportedAt,
        receivedAt: now,
      },
    });
    await tx.agentCredential.update({
      where: { id: credentialId },
      data: { lastUsedAt: now },
    });
    return heartbeat;
  });
}
