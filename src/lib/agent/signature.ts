import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const AGENT_SIGNATURE_VERSION = 'v1' as const;
export const DEFAULT_AGENT_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface AgentSignatureInput {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  idempotencyKey: string;
  body: string | Uint8Array;
}

export function hashAgentBody(body: string | Uint8Array): string {
  return createHash('sha256').update(body).digest('hex');
}

export function createAgentCanonicalRequest(input: AgentSignatureInput): string {
  if (!input.path.startsWith('/')) throw new Error('Signature path must start with /');
  return [
    AGENT_SIGNATURE_VERSION,
    input.method.toUpperCase(),
    input.path,
    input.timestamp,
    input.nonce,
    input.idempotencyKey,
    hashAgentBody(input.body),
  ].join('\n');
}

export function createAgentSignature(
  secret: string | Uint8Array,
  input: AgentSignatureInput,
): string {
  return createHmac('sha256', secret).update(createAgentCanonicalRequest(input)).digest('hex');
}

export interface VerifyAgentSignatureOptions {
  now?: Date;
  maxClockSkewMs?: number;
}

export function verifyAgentSignature(
  secret: string | Uint8Array,
  input: AgentSignatureInput,
  providedSignature: string,
  options: VerifyAgentSignatureOptions = {},
): boolean {
  const timestampMs = Date.parse(input.timestamp);
  if (!Number.isFinite(timestampMs)) return false;
  const nowMs = (options.now || new Date()).getTime();
  if (Math.abs(nowMs - timestampMs) > (options.maxClockSkewMs ?? DEFAULT_AGENT_CLOCK_SKEW_MS)) {
    return false;
  }
  if (!/^[a-f0-9]{64}$/i.test(providedSignature)) return false;

  const expected = Buffer.from(createAgentSignature(secret, input), 'hex');
  const provided = Buffer.from(providedSignature, 'hex');
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}
