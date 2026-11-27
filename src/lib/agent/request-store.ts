import { AgentRequestStatus, Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import type { VerifiedAgentRequest } from './auth';
import { decideAgentRequestRecovery, getAgentRequestRecoveryTimeoutMs } from './request-recovery';

export class AgentRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

export type AgentRequestStart =
  | { duplicate: false; requestId: string; leaseToken: string; recovered: boolean }
  | {
      duplicate: true;
      requestId: string;
      status: AgentRequestStatus;
      responseStatus: number | null;
      errorCode: string | null;
      draftIds: string[];
    };

function duplicateRequestResult(
  existing: {
    id: string;
    bodyHash: string;
    status: AgentRequestStatus;
    responseStatus: number | null;
    errorCode: string | null;
    drafts: Array<{ id: string }>;
  },
  bodyHash: string,
): AgentRequestStart {
  if (existing.bodyHash !== bodyHash) {
    throw new AgentRequestError(
      'IDEMPOTENCY_CONFLICT',
      'Idempotency key was used with another body',
    );
  }
  return {
    duplicate: true,
    requestId: existing.id,
    status: existing.status,
    responseStatus: existing.responseStatus,
    errorCode: existing.errorCode,
    draftIds: existing.drafts.map((draft) => draft.id),
  };
}

type ExistingAgentRequest = Parameters<typeof duplicateRequestResult>[0] & {
  receivedAt: Date;
};

async function resolveExistingRequest(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  existing: ExistingAgentRequest,
  bodyHash: string,
  now: Date,
): Promise<AgentRequestStart> {
  if (existing.bodyHash !== bodyHash) {
    throw new AgentRequestError(
      'IDEMPOTENCY_CONFLICT',
      'Idempotency key was used with another body',
    );
  }
  const decision = decideAgentRequestRecovery(
    {
      status: existing.status,
      receivedAt: existing.receivedAt,
      draftIds: existing.drafts.map((draft) => draft.id),
    },
    now,
    getAgentRequestRecoveryTimeoutMs(),
  );
  if (decision.action === 'RETURN_TERMINAL' || decision.action === 'RETURN_IN_PROGRESS') {
    return duplicateRequestResult(existing, bodyHash);
  }
  if (decision.action === 'RECONCILE_ACCEPTED') {
    const reconciled = await tx.agentRequest.updateMany({
      where: {
        id: existing.id,
        status: AgentRequestStatus.RECEIVED,
        receivedAt: existing.receivedAt,
      },
      data: {
        status: AgentRequestStatus.ACCEPTED,
        responseStatus: 201,
        errorCode: null,
        completedAt: now,
      },
    });
    if (reconciled.count === 1) {
      return duplicateRequestResult(
        {
          ...existing,
          status: AgentRequestStatus.ACCEPTED,
          responseStatus: 201,
          errorCode: null,
        },
        bodyHash,
      );
    }
  } else {
    const reclaimed = await tx.agentRequest.updateMany({
      where: {
        id: existing.id,
        status: AgentRequestStatus.RECEIVED,
        receivedAt: existing.receivedAt,
      },
      data: {
        receivedAt: now,
        responseStatus: null,
        errorCode: null,
        completedAt: null,
      },
    });
    if (reclaimed.count === 1) {
      return {
        duplicate: false,
        requestId: existing.id,
        leaseToken: now.toISOString(),
        recovered: true,
      };
    }
  }
  const current = await tx.agentRequest.findUniqueOrThrow({
    where: { id: existing.id },
    include: { drafts: { select: { id: true } } },
  });
  return duplicateRequestResult(current, bodyHash);
}

export async function beginAgentRequest(
  auth: VerifiedAgentRequest,
  schemaVersion: string,
  method: string,
  path: string,
  retryCount = 0,
): Promise<AgentRequestStart> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const now = new Date();
        const existing = await tx.agentRequest.findUnique({
          where: {
            credentialId_idempotencyKey: {
              credentialId: auth.credential.id,
              idempotencyKey: auth.idempotencyKey,
            },
          },
          include: { drafts: { select: { id: true } } },
        });
        if (existing) return resolveExistingRequest(tx, existing, auth.bodyHash, now);
        const replay = await tx.agentRequest.findUnique({
          where: { credentialId_nonce: { credentialId: auth.credential.id, nonce: auth.nonce } },
          select: { id: true },
        });
        if (replay) throw new AgentRequestError('REPLAY_DETECTED', 'Nonce has already been used');
        const request = await tx.agentRequest.create({
          data: {
            credentialId: auth.credential.id,
            idempotencyKey: auth.idempotencyKey,
            nonce: auth.nonce,
            schemaVersion,
            method,
            path,
            requestTimestamp: new Date(auth.timestamp),
            bodyHash: auth.bodyHash,
            signatureVersion: auth.signatureVersion,
            status: AgentRequestStatus.RECEIVED,
            remoteAddressHash: auth.remoteAddressHash,
            receivedAt: now,
            expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
          },
        });
        return {
          duplicate: false,
          requestId: request.id,
          leaseToken: now.toISOString(),
          recovered: false,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
      throw error;
    }
    if (retryCount < 1) {
      return beginAgentRequest(auth, schemaVersion, method, path, retryCount + 1);
    }
    const replay = await prisma.agentRequest.findUnique({
      where: { credentialId_nonce: { credentialId: auth.credential.id, nonce: auth.nonce } },
      select: { id: true },
    });
    if (replay) throw new AgentRequestError('REPLAY_DETECTED', 'Nonce has already been used');
    throw error;
  }
}

export async function completeAgentRequest(
  requestId: string,
  responseStatus: number,
  leaseToken?: string,
) {
  const completed = await prisma.agentRequest.updateMany({
    where: {
      id: requestId,
      status: AgentRequestStatus.RECEIVED,
      ...(leaseToken ? { receivedAt: new Date(leaseToken) } : {}),
    },
    data: { status: AgentRequestStatus.ACCEPTED, responseStatus, completedAt: new Date() },
  });
  if (completed.count === 1) return true;
  const current = await prisma.agentRequest.findUnique({
    where: { id: requestId },
    select: { status: true },
  });
  if (current?.status === AgentRequestStatus.ACCEPTED) return false;
  throw new AgentRequestError('REQUEST_LEASE_LOST', 'Request processing lease is no longer owned');
}

export async function failAgentRequest(
  requestId: string,
  errorCode: string,
  responseStatus: number,
  leaseToken?: string,
) {
  const failed = await prisma.agentRequest.updateMany({
    where: {
      id: requestId,
      status: AgentRequestStatus.RECEIVED,
      ...(leaseToken ? { receivedAt: new Date(leaseToken) } : {}),
    },
    data: {
      status: AgentRequestStatus.FAILED,
      errorCode: errorCode.slice(0, 100),
      responseStatus,
      completedAt: new Date(),
    },
  });
  return failed.count === 1;
}
