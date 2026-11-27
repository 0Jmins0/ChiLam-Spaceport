import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface RadarConfig {
  databasePath: string;
  workerId: string;
  pollIntervalMs: number;
  leaseTimeoutMs: number;
  metrics: { host: string; port: number };
  ollama: {
    baseUrl: string;
    defaultModel: string;
    fallbackModel: string;
    contextTokens: number;
    timeoutMs: number;
    maxAttemptsPerModel: number;
  };
  agent: {
    baseUrl: string;
    ingestPath: string;
    keyId: string;
    secretEnv: string;
    timeoutMs: number;
  };
  feeds: {
    schedulerIntervalMs: number;
    maxRedirects: number;
    maxResponseBytes: number;
    userAgent: string;
    sources: FeedSourceConfig[];
  };
}

export interface FeedSourceConfig {
  key: string;
  name: string;
  url: string;
  enabled: boolean;
  intervalMs: number;
  priority?: number;
  requestTimeoutMs?: number;
  maxItemsPerPoll?: number;
}

function requirePositiveInteger(value: unknown, name: string): number {
  if (!Number.isInteger(value) || Number(value) <= 0)
    throw new Error(`${name} must be a positive integer`);
  return Number(value);
}

export function loadConfig(path = process.env.NEWS_RADAR_CONFIG ?? './config.json'): RadarConfig {
  const configPath = resolve(path);
  const raw = readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(raw) as RadarConfig;
  parsed.feeds ??= {
    schedulerIntervalMs: 30_000,
    maxRedirects: 5,
    maxResponseBytes: 4 * 1024 * 1024,
    userAgent: 'ChiLam-News-Radar/0.2',
    sources: [],
  };
  parsed.pollIntervalMs = requirePositiveInteger(parsed.pollIntervalMs, 'pollIntervalMs');
  parsed.leaseTimeoutMs = requirePositiveInteger(parsed.leaseTimeoutMs, 'leaseTimeoutMs');
  parsed.metrics.port = requirePositiveInteger(parsed.metrics.port, 'metrics.port');
  parsed.ollama.contextTokens = requirePositiveInteger(
    parsed.ollama.contextTokens,
    'ollama.contextTokens',
  );
  parsed.ollama.timeoutMs = requirePositiveInteger(parsed.ollama.timeoutMs, 'ollama.timeoutMs');
  parsed.ollama.maxAttemptsPerModel = requirePositiveInteger(
    parsed.ollama.maxAttemptsPerModel,
    'ollama.maxAttemptsPerModel',
  );
  parsed.agent.timeoutMs = requirePositiveInteger(parsed.agent.timeoutMs, 'agent.timeoutMs');
  parsed.feeds.schedulerIntervalMs = requirePositiveInteger(
    parsed.feeds.schedulerIntervalMs,
    'feeds.schedulerIntervalMs',
  );
  parsed.feeds.maxResponseBytes = requirePositiveInteger(
    parsed.feeds.maxResponseBytes,
    'feeds.maxResponseBytes',
  );
  if (!Number.isInteger(parsed.feeds.maxRedirects) || parsed.feeds.maxRedirects < 0) {
    throw new Error('feeds.maxRedirects must be a non-negative integer');
  }
  if (!parsed.feeds.userAgent.trim()) throw new Error('feeds.userAgent is required');
  if (!Array.isArray(parsed.feeds.sources)) throw new Error('feeds.sources must be an array');
  const sourceKeys = new Set<string>();
  for (const [index, source] of parsed.feeds.sources.entries()) {
    if (!source.key.trim()) throw new Error(`feeds.sources[${index}].key is required`);
    if (sourceKeys.has(source.key)) throw new Error(`Duplicate feed source key: ${source.key}`);
    sourceKeys.add(source.key);
    if (!source.name.trim()) throw new Error(`feeds.sources[${index}].name is required`);
    const url = new URL(source.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`feeds.sources[${index}].url must use HTTP(S)`);
    }
    source.intervalMs = requirePositiveInteger(
      source.intervalMs,
      `feeds.sources[${index}].intervalMs`,
    );
    if (source.requestTimeoutMs !== undefined) {
      source.requestTimeoutMs = requirePositiveInteger(
        source.requestTimeoutMs,
        `feeds.sources[${index}].requestTimeoutMs`,
      );
    }
    if (source.maxItemsPerPoll !== undefined) {
      source.maxItemsPerPoll = requirePositiveInteger(
        source.maxItemsPerPoll,
        `feeds.sources[${index}].maxItemsPerPoll`,
      );
    }
  }
  if (!parsed.workerId.trim()) throw new Error('workerId is required');
  if (!parsed.agent.ingestPath.startsWith('/'))
    throw new Error('agent.ingestPath must start with /');
  return parsed;
}
