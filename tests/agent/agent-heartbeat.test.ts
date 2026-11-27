import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateAgentHeartbeat } from '../../src/lib/agent/heartbeat';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const read = (relativePath: string) =>
  readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');

function heartbeat() {
  return {
    schemaVersion: 'heartbeat-v1',
    workerId: 'windows-radar-01',
    workerVersion: '0.1.0',
    status: 'HEALTHY',
    reportedAt: new Date().toISOString(),
    ollama: { healthy: true, model: 'qwen3.5:4b', latencyMs: 23 },
    gpu: {
      available: true,
      name: 'NVIDIA GeForce RTX 4060 Ti',
      memoryTotalMb: 16380,
      memoryUsedMb: 4096,
      utilizationPercent: 42,
      temperatureC: 58,
    },
    queues: { pending: 3, aiPending: 1, outboxPending: 1, assetPending: 1, failed: 0 },
    system: { uptimeSeconds: 3600, processRssMb: 180, diskFreeMb: 300000 },
    lastError: null,
  };
}

test('heartbeat-v1 accepts bounded operational metrics', () => {
  const result = validateAgentHeartbeat(heartbeat());
  assert.equal(result.workerId, 'windows-radar-01');
  assert.equal(result.ollama.model, 'qwen3.5:4b');
  assert.equal(result.queues.pending, 3);
});

test('heartbeat-v1 rejects unknown fields, stale timestamps, and unbounded metrics', () => {
  assert.throws(
    () => validateAgentHeartbeat({ ...heartbeat(), secret: 'must-not-be-stored' }),
    /unsupported fields/,
  );
  assert.throws(
    () =>
      validateAgentHeartbeat({
        ...heartbeat(),
        reportedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString(),
      }),
    /within 10 minutes/,
  );
  assert.throws(
    () =>
      validateAgentHeartbeat({
        ...heartbeat(),
        gpu: { ...heartbeat().gpu, utilizationPercent: 101 },
      }),
    /between 0 and 100/,
  );
});

test('heartbeat endpoint authenticates before JSON parsing and persists only sanitized data', () => {
  const route = read('src/app/api/agent/v1/heartbeat/route.ts');
  const service = read('src/lib/agent/heartbeat.ts');
  assert.match(route, /INGESTION_AGENT_ENABLED/);
  assert.match(route, /verifyAgentRequest\(request, 'heartbeat'\)/);
  assert.ok(
    route.indexOf("verifyAgentRequest(request, 'heartbeat')") < route.indexOf('JSON.parse'),
  );
  assert.match(route, /beginAgentRequest/);
  assert.match(service, /agentHeartbeat\.upsert/);
  assert.match(service, /lastUsedAt: now/);
  assert.match(service, /exactKeys/);
});

test('operations page exposes heartbeat health without client-side secret data', () => {
  const page = read('src/app/admin/operations/page.tsx');
  const component = read('src/components/admin/ingestion/CredentialManager.tsx');
  assert.match(page, /heartbeat:/);
  assert.match(component, /5 \* 60 \* 1000/);
  assert.match(component, /Ollama/);
  assert.match(component, /memoryUsedMb/);
  assert.match(component, /queues/);
  assert.doesNotMatch(component, /secretCiphertext/);
});

test('runtime config endpoint is signed, scoped, and excludes secrets', () => {
  const route = read('src/app/api/agent/v1/config/route.ts');
  const config = read('src/lib/agent/runtime-config.ts');
  assert.match(route, /INGESTION_AGENT_ENABLED/);
  assert.match(route, /verifyAgentRequest\(request, 'config'\)/);
  assert.match(route, /beginAgentRequest/);
  assert.match(config, /cloudProviderEnabled: false/);
  assert.match(config, /directPublicationAllowed: false/);
  assert.match(config, /status: 'VERIFIED'/);
  assert.match(config, /method: \{ in: \['RSS', 'ATOM'\] \}/);
  assert.match(config, /feedUrl: \{ not: null \}/);
  assert.doesNotMatch(config, /secret|credential|masterKey/i);
});
