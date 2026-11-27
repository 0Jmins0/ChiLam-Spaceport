import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  AgentCredentialStatus,
  IngestionActorType,
  IngestionAuditAction,
} from '@/generated/prisma/enums';

const CIPHER = 'aes-256-gcm';
const CIPHERTEXT_VERSION = 'gcm1';
const MASTER_KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export const AGENT_CREDENTIAL_SCOPES = ['ingest', 'config', 'heartbeat', 'assets'] as const;
export type AgentCredentialScope = (typeof AGENT_CREDENTIAL_SCOPES)[number];

export interface AgentCredentialMaterial {
  keyId: string;
  secret: string;
  secretCiphertext: string;
  secretFingerprint: string;
  encryptionKeyVersion: number;
}

export interface CreateAgentCredentialInput {
  name: unknown;
  scopes: unknown;
  rateLimitPerMinute?: unknown;
  expiresAt?: unknown;
}

export interface RevokeAgentCredentialInput {
  reason?: unknown;
}

export class AgentCredentialStoreError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'AgentCredentialStoreError';
  }
}

function getCurrentKeyVersion(): number {
  const rawVersion = process.env.AGENT_CREDENTIAL_KEY_VERSION;
  if (!rawVersion || !/^\d+$/.test(rawVersion)) {
    throw new Error('AGENT_CREDENTIAL_KEY_VERSION must be a positive integer');
  }
  const version = Number(rawVersion);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error('AGENT_CREDENTIAL_KEY_VERSION must be a positive integer');
  }
  return version;
}

function getMasterKey(keyVersion: number): Buffer {
  if (!Number.isSafeInteger(keyVersion) || keyVersion < 1) {
    throw new Error('Agent credential key version must be a positive integer');
  }
  const variableName = `AGENT_CREDENTIAL_MASTER_KEY_V${keyVersion}`;
  const encoded = process.env[variableName];
  if (!encoded) throw new Error(`${variableName} is required`);
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new Error(`${variableName} must be valid base64`);
  }
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== MASTER_KEY_BYTES || key.toString('base64') !== encoded) {
    throw new Error(`${variableName} must contain exactly 32 bytes encoded as base64`);
  }
  return key;
}

function encryptionAad(keyVersion: number): Buffer {
  return Buffer.from(`chilam-agent-credential:${CIPHERTEXT_VERSION}:v${keyVersion}`, 'utf8');
}

function encryptAgentCredentialSecret(secret: string, keyVersion: number): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, getMasterKey(keyVersion), iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  cipher.setAAD(encryptionAad(keyVersion));
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [
    CIPHERTEXT_VERSION,
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

export function decryptAgentCredentialSecret(ciphertext: string, keyVersion: number): string {
  try {
    const [format, encodedIv, encodedTag, encodedPayload, ...extra] = ciphertext.split('.');
    if (
      format !== CIPHERTEXT_VERSION ||
      !encodedIv ||
      !encodedTag ||
      !encodedPayload ||
      extra.length
    ) {
      throw new Error('Invalid ciphertext format');
    }
    const iv = Buffer.from(encodedIv, 'base64url');
    const tag = Buffer.from(encodedTag, 'base64url');
    const payload = Buffer.from(encodedPayload, 'base64url');
    if (iv.length !== IV_BYTES || tag.length !== AUTH_TAG_BYTES || payload.length === 0) {
      throw new Error('Invalid ciphertext payload');
    }
    const decipher = createDecipheriv(CIPHER, getMasterKey(keyVersion), iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAAD(encryptionAad(keyVersion));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(payload), decipher.final()]).toString('utf8');
  } catch (error) {
    if (error instanceof Error && error.message.includes('AGENT_CREDENTIAL_MASTER_KEY_'))
      throw error;
    throw new Error('Agent credential ciphertext authentication failed');
  }
}

export function fingerprintAgentSecret(secret: string): string {
  return `sha256:${createHash('sha256').update(secret, 'utf8').digest('base64url')}`;
}

export function createAgentCredentialMaterial(): AgentCredentialMaterial {
  const encryptionKeyVersion = getCurrentKeyVersion();
  const secret = randomBytes(32).toString('base64url');
  return {
    keyId: `agk_${randomBytes(18).toString('base64url')}`,
    secret,
    secretCiphertext: encryptAgentCredentialSecret(secret, encryptionKeyVersion),
    secretFingerprint: fingerprintAgentSecret(secret),
    encryptionKeyVersion,
  };
}

function validationError(message: string) {
  return new AgentCredentialStoreError('VALIDATION_ERROR', message, 400);
}

function validateScopes(value: unknown): AgentCredentialScope[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw validationError('scopes must be a non-empty array');
  }
  const allowed = new Set<string>(AGENT_CREDENTIAL_SCOPES);
  const scopes = [...new Set(value)];
  if (scopes.some((scope) => typeof scope !== 'string' || !allowed.has(scope))) {
    throw validationError(`scopes may only contain: ${AGENT_CREDENTIAL_SCOPES.join(', ')}`);
  }
  return scopes as AgentCredentialScope[];
}

function validateCreateInput(input: CreateAgentCredentialInput) {
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 120) {
    throw validationError('name must contain 1-120 characters');
  }
  const rateLimit = input.rateLimitPerMinute ?? 30;
  if (!Number.isInteger(rateLimit) || (rateLimit as number) < 1 || (rateLimit as number) > 600) {
    throw validationError('rateLimitPerMinute must be an integer between 1 and 600');
  }
  let expiresAt: Date | null = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== '') {
    if (typeof input.expiresAt !== 'string')
      throw validationError('expiresAt must be an ISO date string');
    expiresAt = new Date(input.expiresAt);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
      throw validationError('expiresAt must be in the future');
    }
  }
  return {
    name: input.name.trim(),
    scopes: validateScopes(input.scopes),
    rateLimitPerMinute: rateLimit as number,
    expiresAt,
  };
}

function validateRevokeReason(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > 500) {
    throw validationError('reason must not exceed 500 characters');
  }
  return value.trim() || null;
}

const safeCredentialSelect = {
  id: true,
  keyId: true,
  name: true,
  secretFingerprint: true,
  encryptionKeyVersion: true,
  scopes: true,
  status: true,
  rateLimitPerMinute: true,
  expiresAt: true,
  lastUsedAt: true,
  revokedAt: true,
  revokeReason: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { id: true, username: true, displayName: true } },
  revokedBy: { select: { id: true, username: true, displayName: true } },
} as const;

export async function listAgentCredentials() {
  const { prisma } = await import('@/lib/db');
  return prisma.agentCredential.findMany({
    select: safeCredentialSelect,
    orderBy: { createdAt: 'desc' },
  });
}

export async function createAgentCredential(adminId: string, input: CreateAgentCredentialInput) {
  const validated = validateCreateInput(input);
  const material = createAgentCredentialMaterial();
  const { prisma } = await import('@/lib/db');
  const credential = await prisma.$transaction(async (tx) => {
    const created = await tx.agentCredential.create({
      data: {
        keyId: material.keyId,
        name: validated.name,
        secretCiphertext: material.secretCiphertext,
        secretFingerprint: material.secretFingerprint,
        encryptionKeyVersion: material.encryptionKeyVersion,
        scopes: validated.scopes,
        rateLimitPerMinute: validated.rateLimitPerMinute,
        expiresAt: validated.expiresAt,
        createdById: adminId,
      },
      select: safeCredentialSelect,
    });
    await tx.ingestionAudit.create({
      data: {
        actorType: IngestionActorType.ADMIN,
        actorUserId: adminId,
        agentCredentialId: created.id,
        action: IngestionAuditAction.EDITED,
        metadata: {
          event: 'agent_credential.created',
          keyId: created.keyId,
          fingerprint: created.secretFingerprint,
          scopes: created.scopes,
          rateLimitPerMinute: created.rateLimitPerMinute,
          encryptionKeyVersion: created.encryptionKeyVersion,
        },
      },
    });
    return created;
  });
  return { credential, secret: material.secret };
}

export async function revokeAgentCredential(
  credentialId: string,
  adminId: string,
  input: RevokeAgentCredentialInput = {},
) {
  if (!credentialId) throw validationError('credential id is required');
  const reason = validateRevokeReason(input.reason);
  const { prisma } = await import('@/lib/db');
  return prisma.$transaction(async (tx) => {
    const existing = await tx.agentCredential.findUnique({
      where: { id: credentialId },
      select: { id: true, status: true },
    });
    if (!existing) {
      throw new AgentCredentialStoreError('NOT_FOUND', 'Agent credential not found', 404);
    }
    if (existing.status === AgentCredentialStatus.REVOKED) {
      return tx.agentCredential.findUniqueOrThrow({
        where: { id: credentialId },
        select: safeCredentialSelect,
      });
    }
    const update = await tx.agentCredential.updateMany({
      where: { id: credentialId, status: { not: AgentCredentialStatus.REVOKED } },
      data: {
        status: AgentCredentialStatus.REVOKED,
        revokedById: adminId,
        revokedAt: new Date(),
        revokeReason: reason,
      },
    });
    const revoked = await tx.agentCredential.findUniqueOrThrow({
      where: { id: credentialId },
      select: safeCredentialSelect,
    });
    if (update.count === 1) {
      await tx.ingestionAudit.create({
        data: {
          actorType: IngestionActorType.ADMIN,
          actorUserId: adminId,
          agentCredentialId: revoked.id,
          action: IngestionAuditAction.EDITED,
          metadata: {
            event: 'agent_credential.revoked',
            keyId: revoked.keyId,
            reason,
          },
        },
      });
    }
    return revoked;
  });
}
