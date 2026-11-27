import { AgentRequestStatus } from '@/generated/prisma/client';

const DEFAULT_RECOVERY_TIMEOUT_MS = 2 * 60 * 1000;
const MIN_RECOVERY_TIMEOUT_MS = 30 * 1000;
const MAX_RECOVERY_TIMEOUT_MS = 15 * 60 * 1000;

export interface AgentRequestRecoverySnapshot {
  status: AgentRequestStatus;
  receivedAt: Date;
  draftIds: string[];
}

export type AgentRequestRecoveryDecision =
  | { action: 'RETURN_TERMINAL' }
  | { action: 'RECONCILE_ACCEPTED' }
  | { action: 'RETURN_IN_PROGRESS' }
  | { action: 'RECLAIM' };

export function getAgentRequestRecoveryTimeoutMs(
  value = process.env.AGENT_REQUEST_RECOVERY_TIMEOUT_SECONDS,
) {
  if (!value) return DEFAULT_RECOVERY_TIMEOUT_MS;
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return DEFAULT_RECOVERY_TIMEOUT_MS;
  return Math.min(
    MAX_RECOVERY_TIMEOUT_MS,
    Math.max(MIN_RECOVERY_TIMEOUT_MS, Math.trunc(seconds * 1000)),
  );
}

export function decideAgentRequestRecovery(
  snapshot: AgentRequestRecoverySnapshot,
  now: Date,
  timeoutMs: number,
): AgentRequestRecoveryDecision {
  if (snapshot.status !== AgentRequestStatus.RECEIVED) {
    return { action: 'RETURN_TERMINAL' };
  }
  if (snapshot.draftIds.length > 0) {
    return { action: 'RECONCILE_ACCEPTED' };
  }
  if (now.getTime() - snapshot.receivedAt.getTime() >= timeoutMs) {
    return { action: 'RECLAIM' };
  }
  return { action: 'RETURN_IN_PROGRESS' };
}
