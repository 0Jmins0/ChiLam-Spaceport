import { AgentRequestStatus, Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import type { VerifiedAgentRequest } from './auth';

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
  | { duplicate: false; requestId: string }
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

export async function beginAgentRequest(
  auth: VerifiedAgentRequest,
  schemaVersion: string,
  method: string,
  path: string,
): Promise<AgentRequestStart> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const existing = await tx.agentRequest.findUnique({
          where: {
            credentialId_idempotencyKey: {
              credentialId: auth.credential.id,
              idempotencyKey: auth.idempotencyKey,
            },
          },
          include: { drafts: { select: { id: true } } },
        });
        if (existing) return duplicateRequestResult(existing, auth.bodyHash);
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
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        });
        return { duplicate: false, requestId: request.id };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
      throw error;
    }
    const existing = await prisma.agentRequest.findUnique({
      where: {
        credentialId_idempotencyKey: {
          credentialId: auth.credential.id,
          idempotencyKey: auth.idempotencyKey,
        },
      },
      include: { drafts: { select: { id: true } } },
    });
    if (existing) return duplicateRequestResult(existing, auth.bodyHash);
    const replay = await prisma.agentRequest.findUnique({
      where: { credentialId_nonce: { credentialId: auth.credential.id, nonce: auth.nonce } },
      select: { id: true },
    });
    if (replay) throw new AgentRequestError('REPLAY_DETECTED', 'Nonce has already been used');
    throw error;
  }
}

export async function completeAgentRequest(requestId: string, responseStatus: number) {
  await prisma.agentRequest.update({
    where: { id: requestId },
    data: { status: AgentRequestStatus.ACCEPTED, responseStatus, completedAt: new Date() },
  });
}

export async function failAgentRequest(
  requestId: string,
  errorCode: string,
  responseStatus: number,
) {
  await prisma.agentRequest.updateMany({
    where: { id: requestId, status: AgentRequestStatus.RECEIVED },
    data: {
      status: AgentRequestStatus.FAILED,
      errorCode: errorCode.slice(0, 100),
      responseStatus,
      completedAt: new Date(),
    },
  });
}
