import { createHash, createHmac, randomUUID } from 'node:crypto';

export const AGENT_SIGNATURE_VERSION = 'v1';

export interface AgentClientConfig {
  baseUrl: string;
  ingestPath: string;
  keyId: string;
  secret: string;
  timeoutMs: number;
}

export interface AgentSubmitOptions {
  idempotencyKey: string;
  timestamp?: Date;
  nonce?: string;
}

type FetchLike = typeof fetch;

export function hashBody(body: string | Uint8Array): string {
  return createHash('sha256').update(body).digest('hex');
}

export function createCanonicalRequest(input: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  idempotencyKey: string;
  body: string | Uint8Array;
}): string {
  if (!input.path.startsWith('/')) throw new Error('Signed path must start with /');
  return [
    AGENT_SIGNATURE_VERSION,
    input.method.toUpperCase(),
    input.path,
    input.timestamp,
    input.nonce,
    input.idempotencyKey,
    hashBody(input.body),
  ].join('\n');
}

export function signRequest(
  secret: string | Uint8Array,
  input: Parameters<typeof createCanonicalRequest>[0],
): string {
  return createHmac('sha256', secret).update(createCanonicalRequest(input)).digest('hex');
}

function assertAgentBaseUrl(value: string): URL {
  const url = new URL(value);
  const localHttp = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !localHttp) {
    throw new Error('Agent API must use HTTPS, except loopback development URLs');
  }
  return url;
}

export class AgentClient {
  private readonly baseUrl: URL;
  private readonly config: AgentClientConfig;
  private readonly fetchImpl: FetchLike;

  constructor(config: AgentClientConfig, fetchImpl: FetchLike = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.baseUrl = assertAgentBaseUrl(config.baseUrl);
    if (!config.ingestPath.startsWith('/')) throw new Error('Agent ingestPath must start with /');
    if (!config.keyId || !config.secret) throw new Error('Agent keyId and secret are required');
  }

  async submit<T>(payload: unknown, options: AgentSubmitOptions): Promise<T> {
    const body = JSON.stringify(payload);
    const timestamp = (options.timestamp ?? new Date()).toISOString();
    const nonce = options.nonce ?? randomUUID();
    const signatureInput = {
      method: 'POST',
      path: this.config.ingestPath,
      timestamp,
      nonce,
      idempotencyKey: options.idempotencyKey,
      body,
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    timer.unref();
    try {
      const response = await this.fetchImpl(new URL(this.config.ingestPath, this.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-agent-key-id': this.config.keyId,
          'x-agent-timestamp': timestamp,
          'x-agent-nonce': nonce,
          'x-agent-signature-version': AGENT_SIGNATURE_VERSION,
          'x-agent-signature': signRequest(this.config.secret, signatureInput),
          'idempotency-key': options.idempotencyKey,
        },
        body,
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`Agent API HTTP ${response.status}: ${text.slice(0, 500)}`);
      return (text ? JSON.parse(text) : null) as T;
    } finally {
      clearTimeout(timer);
    }
  }
}
