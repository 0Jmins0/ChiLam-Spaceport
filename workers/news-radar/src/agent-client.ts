import { createHash, createHmac, randomUUID } from 'node:crypto';

export const AGENT_SIGNATURE_VERSION = 'v1';

export interface AgentClientConfig {
  baseUrl: string;
  ingestPath: string;
  configPath?: string;
  heartbeatPath?: string;
  commandsPath?: string;
  assetCompletePathTemplate?: string;
  assetAcquirePathTemplate?: string;
  keyId: string;
  secret: string;
  timeoutMs: number;
}

export interface AgentSubmitOptions {
  idempotencyKey: string;
  timestamp?: Date;
  nonce?: string;
}

export interface AgentRequestOptions {
  idempotencyKey?: string;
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
    const configPath = config.configPath ?? '/api/agent/v1/config';
    const heartbeatPath = config.heartbeatPath ?? '/api/agent/v1/heartbeat';
    const commandsPath = config.commandsPath ?? '/api/agent/v1/commands';
    const completionTemplate =
      config.assetCompletePathTemplate ?? '/api/agent/v1/assets/{id}/complete';
    const acquisitionTemplate =
      config.assetAcquirePathTemplate ?? '/api/agent/v1/assets/{id}/acquire';
    if (!configPath.startsWith('/')) throw new Error('Agent configPath must start with /');
    if (!heartbeatPath.startsWith('/')) throw new Error('Agent heartbeatPath must start with /');
    if (!commandsPath.startsWith('/')) throw new Error('Agent commandsPath must start with /');
    if (!completionTemplate.startsWith('/') || !completionTemplate.includes('{id}')) {
      throw new Error('Agent assetCompletePathTemplate must contain {id} and start with /');
    }
    if (!acquisitionTemplate.startsWith('/') || !acquisitionTemplate.includes('{id}')) {
      throw new Error('Agent assetAcquirePathTemplate must contain {id} and start with /');
    }
    if (!config.keyId || !config.secret) throw new Error('Agent keyId and secret are required');
  }

  async submit<T>(payload: unknown, options: AgentSubmitOptions): Promise<T> {
    return this.signedRequest<T>('POST', this.config.ingestPath, JSON.stringify(payload), options);
  }

  async fetchConfig<T>(options: AgentRequestOptions = {}): Promise<T> {
    const path = this.config.configPath ?? '/api/agent/v1/config';
    return this.signedRequest<T>('GET', path, '', {
      ...options,
      idempotencyKey: options.idempotencyKey ?? `config-read:${randomUUID()}`,
    });
  }

  async sendHeartbeat<T>(payload: unknown, options: AgentRequestOptions = {}): Promise<T> {
    const path = this.config.heartbeatPath ?? '/api/agent/v1/heartbeat';
    return this.signedRequest<T>('POST', path, JSON.stringify(payload), {
      ...options,
      idempotencyKey: options.idempotencyKey ?? `heartbeat:${randomUUID()}`,
    });
  }

  async pollCommands<T>(options: AgentRequestOptions = {}): Promise<T> {
    const path = this.config.commandsPath ?? '/api/agent/v1/commands';
    return this.signedRequest<T>('GET', path, '', {
      ...options,
      idempotencyKey: options.idempotencyKey ?? `command-poll:${randomUUID()}`,
    });
  }

  async completeAsset<T>(
    assetId: string,
    payload: { success: boolean; objectKey: string; leaseExpiresAt: string; error?: string },
    options: AgentRequestOptions = {},
  ): Promise<T> {
    if (!assetId.trim()) throw new Error('Asset ID is required');
    const template = this.config.assetCompletePathTemplate ?? '/api/agent/v1/assets/{id}/complete';
    const path = template.replace('{id}', encodeURIComponent(assetId));
    return this.signedRequest<T>('POST', path, JSON.stringify(payload), {
      ...options,
      idempotencyKey: options.idempotencyKey ?? `asset-complete:${randomUUID()}`,
    });
  }

  async completeAssetAcquisition<T>(
    assetId: string,
    payload:
      | {
          success: true;
          leaseExpiresAt: string;
          localCacheKey: string;
          sha256: string;
          mimeType: string;
          fileSize: number;
          width: number;
          height: number;
          ai: {
            category: string;
            isRelevant: boolean;
            confidence: number;
            notes: string;
            model: string;
            processedAt: string;
          };
        }
      | { success: false; leaseExpiresAt: string; error: string },
    options: AgentRequestOptions = {},
  ): Promise<T> {
    if (!assetId.trim()) throw new Error('Asset ID is required');
    const template = this.config.assetAcquirePathTemplate ?? '/api/agent/v1/assets/{id}/acquire';
    const path = template.replace('{id}', encodeURIComponent(assetId));
    return this.signedRequest<T>('POST', path, JSON.stringify(payload), {
      ...options,
      idempotencyKey: options.idempotencyKey ?? `asset-acquire:${randomUUID()}`,
    });
  }

  private async signedRequest<T>(
    method: 'GET' | 'POST',
    path: string,
    body: string,
    options: AgentRequestOptions & { idempotencyKey: string },
  ): Promise<T> {
    const timestamp = (options.timestamp ?? new Date()).toISOString();
    const nonce = options.nonce ?? randomUUID();
    const signatureInput = {
      method,
      path,
      timestamp,
      nonce,
      idempotencyKey: options.idempotencyKey,
      body,
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    timer.unref();
    try {
      const response = await this.fetchImpl(new URL(path, this.baseUrl), {
        method,
        headers: {
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
          'x-agent-key-id': this.config.keyId,
          'x-agent-timestamp': timestamp,
          'x-agent-nonce': nonce,
          'x-agent-signature-version': AGENT_SIGNATURE_VERSION,
          'x-agent-signature': signRequest(this.config.secret, signatureInput),
          'idempotency-key': options.idempotencyKey,
        },
        ...(method === 'POST' ? { body } : {}),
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
