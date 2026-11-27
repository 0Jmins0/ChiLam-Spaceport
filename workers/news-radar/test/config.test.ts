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
  };
  try {
    writeFileSync(path, `\uFEFF${JSON.stringify(value)}`, 'utf8');
    assert.equal(loadConfig(path).workerId, 'worker-1');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
