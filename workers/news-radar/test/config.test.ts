import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadConfig } from '#src/config';

test('loads Windows UTF-8 BOM configuration files', () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-config-'));
  const path = join(directory, 'config.json');
  const value = {
    databasePath: './data/test.sqlite',
    workerId: 'worker-1',
    pollIntervalMs: 1000,
    leaseTimeoutMs: 300000,
    metrics: { host: '127.0.0.1', port: 9464 },
    ollama: {
      baseUrl: 'http://127.0.0.1:11434',
      defaultModel: 'qwen3.5:4b',
      fallbackModel: 'qwen3:8b',
      contextTokens: 4096,
      timeoutMs: 120000,
      maxAttemptsPerModel: 2,
    },
    agent: {
      baseUrl: 'http://127.0.0.1:3000',
      ingestPath: '/api/agent/v1/ingest',
      keyId: 'key-1',
      secretEnv: 'NEWS_RADAR_AGENT_SECRET',
      timeoutMs: 30000,
    },
    feeds: {
      schedulerIntervalMs: 30000,
      maxRedirects: 5,
      maxResponseBytes: 4194304,
      userAgent: 'ChiLam-News-Radar-Test/1.0',
      sources: [],
    },
  };
  try {
    writeFileSync(path, `\uFEFF${JSON.stringify(value)}`, 'utf8');
    const loaded = loadConfig(path);
    assert.equal(loaded.workerId, 'worker-1');
    assert.deepEqual(loaded.aiProvider, { mode: 'OLLAMA', cloud: { enabled: false } });
    assert.equal(loaded.feeds.lookbackDays, 7);
    assert.equal(loaded.agent.commandsPath, '/api/agent/v1/commands');
    assert.equal(loaded.agent.configPath, '/api/agent/v1/config');
    assert.equal(loaded.agent.heartbeatPath, '/api/agent/v1/heartbeat');
    assert.equal(loaded.agent.assetAcquirePathTemplate, '/api/agent/v1/assets/{id}/acquire');
    assert.deepEqual(loaded.remoteConfig, { enabled: false, refreshIntervalMs: 300_000 });
    assert.deepEqual(loaded.heartbeat, { enabled: false, intervalMs: 60_000 });
    assert.deepEqual(loaded.maintenance, {
      backupDirectory: './data/backups',
      successfulQueueRetentionDays: 30,
      metricsRetentionDays: 30,
      deadLetterRetentionDays: 90,
      backupRetentionDays: 30,
      backupOverdueHours: 48,
      minimumFreeDiskMb: 2_048,
      pendingAgeWarningSeconds: 3_600,
    });
    assert.equal(loaded.assetPromotion.enabled, false);
    assert.equal(loaded.assetPromotion.downloadTimeoutMs, 60_000);
    assert.equal(loaded.assetPromotion.maxDownloadRedirects, 3);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects unsafe acquisition paths and more than three image redirects', () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-config-'));
  const path = join(directory, 'config.json');
  const value = {
    databasePath: './data/test.sqlite',
    workerId: 'worker-1',
    pollIntervalMs: 1000,
    leaseTimeoutMs: 300000,
    metrics: { host: '127.0.0.1', port: 9464 },
    ollama: {
      baseUrl: 'http://127.0.0.1:11434',
      defaultModel: 'qwen3.5:4b',
      fallbackModel: 'qwen3:8b',
      contextTokens: 4096,
      timeoutMs: 120000,
      maxAttemptsPerModel: 2,
    },
    agent: {
      baseUrl: 'http://127.0.0.1:3000',
      ingestPath: '/api/agent/v1/ingest',
      assetAcquirePathTemplate: '/api/agent/v1/assets/acquire',
      keyId: 'key-1',
      secretEnv: 'NEWS_RADAR_AGENT_SECRET',
      timeoutMs: 30000,
    },
    assetPromotion: {
      enabled: true,
      cacheRoot: './cache/private-assets',
      pollIntervalMs: 5000,
      maxAttempts: 5,
      maxErrorLength: 1000,
      uploadTimeoutMs: 120000,
      downloadTimeoutMs: 60000,
      maxDownloadRedirects: 4,
    },
  };
  try {
    writeFileSync(path, JSON.stringify(value), 'utf8');
    assert.throws(() => loadConfig(path), /assetAcquirePathTemplate/);
    value.agent.assetAcquirePathTemplate = '/api/agent/v1/assets/{id}/acquire';
    writeFileSync(path, JSON.stringify(value), 'utf8');
    assert.throws(() => loadConfig(path), /between 0 and 3/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('adds a disabled empty feed configuration for pre-P7.6 config files', () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-config-'));
  const path = join(directory, 'config.json');
  const value = {
    databasePath: './data/test.sqlite',
    workerId: 'worker-1',
    pollIntervalMs: 1000,
    leaseTimeoutMs: 300000,
    metrics: { host: '127.0.0.1', port: 9464 },
    ollama: {
      baseUrl: 'http://127.0.0.1:11434',
      defaultModel: 'qwen3.5:4b',
      fallbackModel: 'qwen3:8b',
      contextTokens: 4096,
      timeoutMs: 120000,
      maxAttemptsPerModel: 2,
    },
    agent: {
      baseUrl: 'http://127.0.0.1:3000',
      ingestPath: '/api/agent/v1/ingest',
      keyId: 'key-1',
      secretEnv: 'NEWS_RADAR_AGENT_SECRET',
      timeoutMs: 30000,
    },
  };
  try {
    writeFileSync(path, JSON.stringify(value), 'utf8');
    const loaded = loadConfig(path);
    assert.deepEqual(loaded.feeds.sources, []);
    assert.equal(loaded.feeds.lookbackDays, 7);
    assert.equal(loaded.feeds.maxRedirects, 5);
    assert.equal(loaded.assetPromotion.cacheRoot, './cache/private-assets');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('fails closed when cloud AI is enabled or a non-Ollama provider is selected', () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-config-'));
  const path = join(directory, 'config.json');
  const base = {
    databasePath: './data/test.sqlite',
    workerId: 'worker-1',
    pollIntervalMs: 1000,
    leaseTimeoutMs: 300000,
    metrics: { host: '127.0.0.1', port: 9464 },
    ollama: {
      baseUrl: 'http://127.0.0.1:11434',
      defaultModel: 'qwen3.5:4b',
      fallbackModel: 'qwen3:8b',
      contextTokens: 4096,
      timeoutMs: 120000,
      maxAttemptsPerModel: 2,
    },
    agent: {
      baseUrl: 'http://127.0.0.1:3000',
      ingestPath: '/api/agent/v1/ingest',
      keyId: 'key-1',
      secretEnv: 'NEWS_RADAR_AGENT_SECRET',
      timeoutMs: 30000,
    },
  };
  try {
    writeFileSync(
      path,
      JSON.stringify({ ...base, aiProvider: { mode: 'OLLAMA', cloud: { enabled: true } } }),
      'utf8',
    );
    assert.throws(() => loadConfig(path), /must remain disabled/);
    writeFileSync(
      path,
      JSON.stringify({ ...base, aiProvider: { mode: 'CLOUD', cloud: { enabled: false } } }),
      'utf8',
    );
    assert.throws(() => loadConfig(path), /Only aiProvider.mode OLLAMA/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('requires a feed lookback window between 1 and 30 days', () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-config-'));
  const path = join(directory, 'config.json');
  const value = {
    databasePath: './data/test.sqlite',
    workerId: 'worker-1',
    pollIntervalMs: 1000,
    leaseTimeoutMs: 300000,
    metrics: { host: '127.0.0.1', port: 9464 },
    ollama: {
      baseUrl: 'http://127.0.0.1:11434',
      defaultModel: 'qwen3.5:4b',
      fallbackModel: 'qwen3:8b',
      contextTokens: 4096,
      timeoutMs: 120000,
      maxAttemptsPerModel: 2,
    },
    agent: {
      baseUrl: 'http://127.0.0.1:3000',
      ingestPath: '/api/agent/v1/ingest',
      keyId: 'key-1',
      secretEnv: 'NEWS_RADAR_AGENT_SECRET',
      timeoutMs: 30000,
    },
    feeds: {
      lookbackDays: 31,
      schedulerIntervalMs: 30000,
      maxRedirects: 5,
      maxResponseBytes: 4194304,
      userAgent: 'test',
      sources: [],
    },
  };
  try {
    writeFileSync(path, JSON.stringify(value), 'utf8');
    assert.throws(() => loadConfig(path), /cannot exceed 30/);
    value.feeds.lookbackDays = 0;
    writeFileSync(path, JSON.stringify(value), 'utf8');
    assert.throws(() => loadConfig(path), /positive integer/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('validates maintenance retention and monitoring boundaries', () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-config-'));
  const path = join(directory, 'config.json');
  const value = {
    databasePath: './data/test.sqlite',
    workerId: 'worker-1',
    pollIntervalMs: 1000,
    leaseTimeoutMs: 300000,
    metrics: { host: '127.0.0.1', port: 9464 },
    ollama: {
      baseUrl: 'http://127.0.0.1:11434',
      defaultModel: 'qwen3.5:4b',
      fallbackModel: 'qwen3:8b',
      contextTokens: 4096,
      timeoutMs: 120000,
      maxAttemptsPerModel: 2,
    },
    agent: {
      baseUrl: 'http://127.0.0.1:3000',
      ingestPath: '/api/agent/v1/ingest',
      keyId: 'key-1',
      secretEnv: 'NEWS_RADAR_AGENT_SECRET',
      timeoutMs: 30000,
    },
    maintenance: {
      backupDirectory: './backups',
      successfulQueueRetentionDays: 0,
      metricsRetentionDays: 30,
      deadLetterRetentionDays: 90,
      backupRetentionDays: 30,
      backupOverdueHours: 48,
      minimumFreeDiskMb: 2048,
      pendingAgeWarningSeconds: 3600,
    },
  };
  try {
    writeFileSync(path, JSON.stringify(value), 'utf8');
    assert.throws(
      () => loadConfig(path),
      /successfulQueueRetentionDays must be a positive integer/,
    );
    value.maintenance.successfulQueueRetentionDays = 3651;
    writeFileSync(path, JSON.stringify(value), 'utf8');
    assert.throws(() => loadConfig(path), /cannot exceed 3650/);
    value.maintenance.successfulQueueRetentionDays = 30;
    value.maintenance.backupDirectory = ' ';
    writeFileSync(path, JSON.stringify(value), 'utf8');
    assert.throws(() => loadConfig(path), /backupDirectory is required/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
