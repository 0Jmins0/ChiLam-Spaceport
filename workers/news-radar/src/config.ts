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
  aiProvider: {
    mode: 'OLLAMA';
    cloud: { enabled: boolean };
  };
  agent: {
    baseUrl: string;
    ingestPath: string;
    configPath: string;
    heartbeatPath: string;
    commandsPath: string;
    assetCompletePathTemplate: string;
    assetAcquirePathTemplate: string;
    keyId: string;
    secretEnv: string;
    timeoutMs: number;
  };
  feeds: {
    lookbackDays: number;
    schedulerIntervalMs: number;
    maxRedirects: number;
    maxResponseBytes: number;
    userAgent: string;
    sources: FeedSourceConfig[];
  };
  remoteConfig: {
    enabled: boolean;
    refreshIntervalMs: number;
  };
  heartbeat: {
    enabled: boolean;
    intervalMs: number;
  };
  maintenance: {
    backupDirectory: string;
    successfulQueueRetentionDays: number;
    metricsRetentionDays: number;
    deadLetterRetentionDays: number;
    backupRetentionDays: number;
    backupOverdueHours: number;
    minimumFreeDiskMb: number;
    pendingAgeWarningSeconds: number;
  };
  assetPromotion: {
    enabled: boolean;
    cacheRoot: string;
    pollIntervalMs: number;
    maxAttempts: number;
    maxErrorLength: number;
    uploadTimeoutMs: number;
    downloadTimeoutMs: number;
    maxDownloadRedirects: number;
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
  platform?: string;
  method?: 'RSS' | 'ATOM';
  keywords?: string[];
  managedBy?: 'LOCAL' | 'REMOTE';
}

function requirePositiveInteger(value: unknown, name: string): number {
  if (!Number.isInteger(value) || Number(value) <= 0)
    throw new Error(`${name} must be a positive integer`);
  return Number(value);
}

function boundedPositiveInteger(value: unknown, name: string, maximum: number): number {
  const parsed = requirePositiveInteger(value, name);
  if (parsed > maximum) throw new Error(`${name} cannot exceed ${maximum}`);
  return parsed;
}

export function loadConfig(path = process.env.NEWS_RADAR_CONFIG ?? './config.json'): RadarConfig {
  const configPath = resolve(path);
  const raw = readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(raw) as RadarConfig;
  parsed.agent.configPath ??= '/api/agent/v1/config';
  parsed.agent.heartbeatPath ??= '/api/agent/v1/heartbeat';
  parsed.agent.commandsPath ??= '/api/agent/v1/commands';
  parsed.agent.assetCompletePathTemplate ??= '/api/agent/v1/assets/{id}/complete';
  parsed.agent.assetAcquirePathTemplate ??= '/api/agent/v1/assets/{id}/acquire';
  parsed.aiProvider ??= { mode: 'OLLAMA', cloud: { enabled: false } };
  parsed.aiProvider.cloud ??= { enabled: false };
  parsed.feeds ??= {
    lookbackDays: 7,
    schedulerIntervalMs: 30_000,
    maxRedirects: 5,
    maxResponseBytes: 4 * 1024 * 1024,
    userAgent: 'ChiLam-News-Radar/0.2',
    sources: [],
  };
  parsed.feeds.lookbackDays ??= 7;
  parsed.remoteConfig ??= { enabled: false, refreshIntervalMs: 300_000 };
  parsed.heartbeat ??= { enabled: false, intervalMs: 60_000 };
  parsed.maintenance ??= {
    backupDirectory: './data/backups',
    successfulQueueRetentionDays: 30,
    metricsRetentionDays: 30,
    deadLetterRetentionDays: 90,
    backupRetentionDays: 30,
    backupOverdueHours: 48,
    minimumFreeDiskMb: 2_048,
    pendingAgeWarningSeconds: 3_600,
  };
  parsed.assetPromotion ??= {
    enabled: false,
    cacheRoot: './cache/private-assets',
    pollIntervalMs: 5_000,
    maxAttempts: 5,
    maxErrorLength: 1_000,
    uploadTimeoutMs: 120_000,
    downloadTimeoutMs: 60_000,
    maxDownloadRedirects: 3,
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
  if (parsed.aiProvider.mode !== 'OLLAMA') {
    throw new Error('Only aiProvider.mode OLLAMA is implemented; refusing cloud AI fallback');
  }
  if (parsed.aiProvider.cloud.enabled !== false) {
    throw new Error('Cloud AI provider is not implemented and must remain disabled');
  }
  if (!parsed.agent.commandsPath.startsWith('/')) {
    throw new Error('agent.commandsPath must start with /');
  }
  if (!parsed.agent.configPath.startsWith('/')) {
    throw new Error('agent.configPath must start with /');
  }
  if (!parsed.agent.heartbeatPath.startsWith('/')) {
    throw new Error('agent.heartbeatPath must start with /');
  }
  if (
    !parsed.agent.assetCompletePathTemplate.startsWith('/') ||
    !parsed.agent.assetCompletePathTemplate.includes('{id}')
  ) {
    throw new Error('agent.assetCompletePathTemplate must contain {id} and start with /');
  }
  if (
    !parsed.agent.assetAcquirePathTemplate.startsWith('/') ||
    !parsed.agent.assetAcquirePathTemplate.includes('{id}')
  ) {
    throw new Error('agent.assetAcquirePathTemplate must contain {id} and start with /');
  }
  parsed.feeds.schedulerIntervalMs = requirePositiveInteger(
    parsed.feeds.schedulerIntervalMs,
    'feeds.schedulerIntervalMs',
  );
  parsed.feeds.lookbackDays = requirePositiveInteger(
    parsed.feeds.lookbackDays,
    'feeds.lookbackDays',
  );
  if (parsed.feeds.lookbackDays > 30) throw new Error('feeds.lookbackDays cannot exceed 30');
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
    if (source.key.length > 100)
      throw new Error(`feeds.sources[${index}].key cannot exceed 100 characters`);
    if (sourceKeys.has(source.key)) throw new Error(`Duplicate feed source key: ${source.key}`);
    sourceKeys.add(source.key);
    if (!source.name.trim()) throw new Error(`feeds.sources[${index}].name is required`);
    if (source.name.length > 200)
      throw new Error(`feeds.sources[${index}].name cannot exceed 200 characters`);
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
    source.managedBy = 'LOCAL';
  }
  if (typeof parsed.remoteConfig.enabled !== 'boolean') {
    throw new Error('remoteConfig.enabled must be a boolean');
  }
  parsed.remoteConfig.refreshIntervalMs = requirePositiveInteger(
    parsed.remoteConfig.refreshIntervalMs,
    'remoteConfig.refreshIntervalMs',
  );
  if (typeof parsed.heartbeat.enabled !== 'boolean') {
    throw new Error('heartbeat.enabled must be a boolean');
  }
  parsed.heartbeat.intervalMs = requirePositiveInteger(
    parsed.heartbeat.intervalMs,
    'heartbeat.intervalMs',
  );
  if (!parsed.maintenance.backupDirectory.trim()) {
    throw new Error('maintenance.backupDirectory is required');
  }
  parsed.maintenance.successfulQueueRetentionDays = boundedPositiveInteger(
    parsed.maintenance.successfulQueueRetentionDays,
    'maintenance.successfulQueueRetentionDays',
    3_650,
  );
  parsed.maintenance.metricsRetentionDays = boundedPositiveInteger(
    parsed.maintenance.metricsRetentionDays,
    'maintenance.metricsRetentionDays',
    3_650,
  );
  parsed.maintenance.deadLetterRetentionDays = boundedPositiveInteger(
    parsed.maintenance.deadLetterRetentionDays,
    'maintenance.deadLetterRetentionDays',
    3_650,
  );
  parsed.maintenance.backupRetentionDays = boundedPositiveInteger(
    parsed.maintenance.backupRetentionDays,
    'maintenance.backupRetentionDays',
    3_650,
  );
  parsed.maintenance.backupOverdueHours = boundedPositiveInteger(
    parsed.maintenance.backupOverdueHours,
    'maintenance.backupOverdueHours',
    24 * 365,
  );
  parsed.maintenance.minimumFreeDiskMb = boundedPositiveInteger(
    parsed.maintenance.minimumFreeDiskMb,
    'maintenance.minimumFreeDiskMb',
    10_000_000,
  );
  parsed.maintenance.pendingAgeWarningSeconds = boundedPositiveInteger(
    parsed.maintenance.pendingAgeWarningSeconds,
    'maintenance.pendingAgeWarningSeconds',
    365 * 24 * 60 * 60,
  );
  if (typeof parsed.assetPromotion.enabled !== 'boolean') {
    throw new Error('assetPromotion.enabled must be a boolean');
  }
  if (!parsed.assetPromotion.cacheRoot.trim()) {
    throw new Error('assetPromotion.cacheRoot is required');
  }
  parsed.assetPromotion.pollIntervalMs = requirePositiveInteger(
    parsed.assetPromotion.pollIntervalMs,
    'assetPromotion.pollIntervalMs',
  );
  parsed.assetPromotion.maxAttempts = requirePositiveInteger(
    parsed.assetPromotion.maxAttempts,
    'assetPromotion.maxAttempts',
  );
  parsed.assetPromotion.maxErrorLength = requirePositiveInteger(
    parsed.assetPromotion.maxErrorLength,
    'assetPromotion.maxErrorLength',
  );
  if (parsed.assetPromotion.maxErrorLength > 2_000) {
    throw new Error('assetPromotion.maxErrorLength cannot exceed 2000');
  }
  parsed.assetPromotion.uploadTimeoutMs = requirePositiveInteger(
    parsed.assetPromotion.uploadTimeoutMs,
    'assetPromotion.uploadTimeoutMs',
  );
  parsed.assetPromotion.downloadTimeoutMs = requirePositiveInteger(
    parsed.assetPromotion.downloadTimeoutMs ?? 60_000,
    'assetPromotion.downloadTimeoutMs',
  );
  parsed.assetPromotion.maxDownloadRedirects ??= 3;
  if (
    !Number.isInteger(parsed.assetPromotion.maxDownloadRedirects) ||
    parsed.assetPromotion.maxDownloadRedirects < 0 ||
    parsed.assetPromotion.maxDownloadRedirects > 3
  ) {
    throw new Error('assetPromotion.maxDownloadRedirects must be an integer between 0 and 3');
  }
  if (!parsed.workerId.trim()) throw new Error('workerId is required');
  if (!parsed.agent.ingestPath.startsWith('/'))
    throw new Error('agent.ingestPath must start with /');
  return parsed;
}
