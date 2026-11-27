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
  if (!parsed.workerId.trim()) throw new Error('workerId is required');
  if (!parsed.agent.ingestPath.startsWith('/'))
    throw new Error('agent.ingestPath must start with /');
  return parsed;
}
