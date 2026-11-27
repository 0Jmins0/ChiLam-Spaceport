import { createHash } from 'node:crypto';
import { AgentCredentialStatus } from '@/generated/prisma/client';
import { consumeRateLimit, getRequestIp } from '@/lib/auth-rate-limit';
import { prisma } from '@/lib/db';
import { decryptAgentCredentialSecret } from './credential-store';
import { AGENT_SIGNATURE_VERSION, hashAgentBody, verifyAgentSignature } from './signature';

export const MAX_AGENT_BODY_BYTES = 12 * 1024 * 1024;

export class AgentAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

export interface VerifiedAgentRequest {
  credential: {
    id: string;
    keyId: string;
    scopes: string[];
    rateLimitPerMinute: number;
  };
  rawBody: string;
  bodyHash: string;
  idempotencyKey: string;
  nonce: string;
  timestamp: string;
  signatureVersion: string;
  remoteAddressHash: string | null;
}

function requiredHeader(request: Request, name: string, maxLength: number) {
  const value = request.headers.get(name)?.trim();
  if (!value || value.length > maxLength)
    throw new AgentAuthError('INVALID_HEADERS', `Missing or invalid ${name}`, 401);
  return value;
}

function hashRemoteAddress(request: Request) {
  const salt = process.env.AGENT_REMOTE_HASH_SALT;
  if (!salt) return null;
  return createHash('sha256')
    .update(`${salt}:${getRequestIp(request)}`)
    .digest('hex');
}

export async function verifyAgentRequest(
  request: Request,
  requiredScope: string,
): Promise<VerifiedAgentRequest> {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_AGENT_BODY_BYTES)
    throw new AgentAuthError('BODY_TOO_LARGE', 'Request body is too large', 413);
  const keyId = requiredHeader(request, 'x-agent-key-id', 100);
  const timestamp = requiredHeader(request, 'x-agent-timestamp', 64);
  const nonce = requiredHeader(request, 'x-agent-nonce', 200);
  const idempotencyKey = requiredHeader(request, 'idempotency-key', 200);
  const signature = requiredHeader(request, 'x-agent-signature', 128);
  const signatureVersion = requiredHeader(request, 'x-agent-signature-version', 20);
  if (signatureVersion !== AGENT_SIGNATURE_VERSION)
    throw new AgentAuthError('UNSUPPORTED_SIGNATURE', 'Unsupported signature version', 401);
  if (
    !/^[A-Za-z0-9._:-]{16,200}$/.test(nonce) ||
    !/^[A-Za-z0-9._:-]{1,200}$/.test(idempotencyKey)
  ) {
    throw new AgentAuthError('INVALID_HEADERS', 'Invalid nonce or idempotency key', 401);
  }

  const ipRateLimit = await consumeRateLimit({
    scope: 'agent-api-ip',
    identity: getRequestIp(request),
    limit: 120,
    windowMs: 60_000,
  });
  if (!ipRateLimit.allowed) {
    throw new AgentAuthError(
      'RATE_LIMITED',
      'Agent authentication rate limit exceeded',
      429,
      ipRateLimit.retryAfterSeconds,
    );
  }

  const credential = await prisma.agentCredential.findUnique({ where: { keyId } });
  if (
    !credential ||
    credential.status !== AgentCredentialStatus.ACTIVE ||
    (credential.expiresAt && credential.expiresAt <= new Date())
  ) {
    throw new AgentAuthError('INVALID_CREDENTIAL', 'Agent credential is not active', 401);
  }
  if (!credential.scopes.includes(requiredScope))
    throw new AgentAuthError('INSUFFICIENT_SCOPE', 'Agent scope is not allowed', 403);

  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_AGENT_BODY_BYTES)
    throw new AgentAuthError('BODY_TOO_LARGE', 'Request body is too large', 413);
  const secret = decryptAgentCredentialSecret(
    credential.secretCiphertext,
    credential.encryptionKeyVersion,
  );
  const path = new URL(request.url).pathname;
  const valid = verifyAgentSignature(
    secret,
    { method: request.method, path, timestamp, nonce, idempotencyKey, body: rawBody },
    signature,
  );
  if (!valid)
    throw new AgentAuthError('INVALID_SIGNATURE', 'Agent signature is invalid or expired', 401);

  const credentialRateLimit = await consumeRateLimit({
    scope: 'agent-api-credential',
    identity: credential.id,
    limit: credential.rateLimitPerMinute,
    windowMs: 60_000,
  });
  if (!credentialRateLimit.allowed) {
    throw new AgentAuthError(
      'RATE_LIMITED',
      'Agent rate limit exceeded',
      429,
      credentialRateLimit.retryAfterSeconds,
    );
  }

  return {
    credential: {
      id: credential.id,
      keyId: credential.keyId,
      scopes: credential.scopes,
      rateLimitPerMinute: credential.rateLimitPerMinute,
    },
    rawBody,
    bodyHash: hashAgentBody(rawBody),
    idempotencyKey,
    nonce,
    timestamp,
    signatureVersion,
    remoteAddressHash: hashRemoteAddress(request),
  };
}
