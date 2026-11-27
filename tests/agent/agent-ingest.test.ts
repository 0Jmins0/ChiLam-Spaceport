import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentRequestStatus } from '../../src/generated/prisma/client';
import example from '../../contracts/ingestion-v1.example.json';
import {
  decideAgentRequestRecovery,
  getAgentRequestRecoveryTimeoutMs,
} from '../../src/lib/agent/request-recovery';
import { validateSubmissionStoredUrls } from '../../src/lib/agent/submission-policy';
import { validateIngestionSubmission } from '../../src/lib/agent/validate';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const read = (relativePath: string) =>
  readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');

test('synthetic ingestion example matches v1 schema and URL storage policy', () => {
  const result = validateIngestionSubmission(example);
  assert.equal(result.success, true);
  if (result.success) assert.deepEqual(validateSubmissionStoredUrls(result.data), []);
});

test('storage URL policy rejects local and metadata candidates', () => {
  const result = validateIngestionSubmission({
    ...example,
    drafts: [{ ...example.drafts[0], originalUrl: 'http://127.0.0.1/private' }],
  });
  assert.equal(result.success, true);
  if (result.success)
    assert.equal(validateSubmissionStoredUrls(result.data)[0]?.code, 'IP_ADDRESS_NOT_ALLOWED');
});

test('agent route verifies signature before parsing and only persists drafts', () => {
  const route = read('src/app/api/agent/v1/ingest/route.ts');
  const auth = read('src/lib/agent/auth.ts');
  const service = read('src/lib/agent/ingest-service.ts');
  assert.ok(route.indexOf('verifyAgentRequest') < route.indexOf('JSON.parse'));
  assert.match(route, /INGESTION_AGENT_ENABLED/);
  assert.match(route, /beginAgentRequest/);
  assert.match(route, /requestLeaseToken = start\.leaseToken/);
  assert.match(route, /completeAgentRequest\(requestId, 201, requestLeaseToken\)/);
  assert.match(service, /targetType: null/);
  assert.match(service, /aiTitle: draft\.aiTitle/);
  assert.match(service, /aiCategory: draft\.aiCategory/);
  assert.match(service, /aiModel: draft\.aiModel/);
  assert.match(service, /ingestionAsset\.create/);
  assert.doesNotMatch(service, /media\.create/);
  assert.ok(auth.indexOf('verifyAgentSignature') < auth.indexOf("scope: 'agent-api-credential'"));
});

test('agent request recovery is bounded and reconciles persisted drafts', () => {
  const now = new Date('2026-11-28T12:00:00.000Z');
  assert.equal(getAgentRequestRecoveryTimeoutMs(undefined), 120_000);
  assert.equal(getAgentRequestRecoveryTimeoutMs('1'), 30_000);
  assert.equal(getAgentRequestRecoveryTimeoutMs('99999'), 900_000);
  assert.deepEqual(
    decideAgentRequestRecovery(
      {
        status: AgentRequestStatus.RECEIVED,
        receivedAt: new Date(now.getTime() - 10_000),
        draftIds: [],
      },
      now,
      120_000,
    ),
    { action: 'RETURN_IN_PROGRESS' },
  );
  assert.deepEqual(
    decideAgentRequestRecovery(
      {
        status: AgentRequestStatus.RECEIVED,
        receivedAt: new Date(now.getTime() - 121_000),
        draftIds: [],
      },
      now,
      120_000,
    ),
    { action: 'RECLAIM' },
  );
  assert.deepEqual(
    decideAgentRequestRecovery(
      {
        status: AgentRequestStatus.RECEIVED,
        receivedAt: now,
        draftIds: ['draft-1'],
      },
      now,
      120_000,
    ),
    { action: 'RECONCILE_ACCEPTED' },
  );
  assert.deepEqual(
    decideAgentRequestRecovery(
      {
        status: AgentRequestStatus.ACCEPTED,
        receivedAt: now,
        draftIds: ['draft-1'],
      },
      now,
      120_000,
    ),
    { action: 'RETURN_TERMINAL' },
  );
});

test('request store uses compare-and-set leases for recovery and completion', () => {
  const store = read('src/lib/agent/request-store.ts');
  assert.match(store, /receivedAt: existing\.receivedAt/);
  assert.match(store, /leaseToken: now\.toISOString\(\)/);
  assert.match(store, /REQUEST_LEASE_LOST/);
  assert.match(store, /leaseToken \? \{ receivedAt: new Date\(leaseToken\) \} : \{\}/);
  assert.match(store, /draftIds: existing\.drafts\.map/);
  assert.match(store, /decision\.action === 'RECONCILE_ACCEPTED'/);
  assert.match(
    store,
    /status: AgentRequestStatus\.RECEIVED,[\s\S]*receivedAt: existing\.receivedAt/,
  );
});

test('all agent routes pass the compare-and-set lease through completion and failure', () => {
  for (const file of [
    'src/app/api/agent/v1/ingest/route.ts',
    'src/app/api/agent/v1/heartbeat/route.ts',
    'src/app/api/agent/v1/config/route.ts',
    'src/app/api/agent/v1/commands/route.ts',
    'src/app/api/agent/v1/assets/[id]/acquire/route.ts',
    'src/app/api/agent/v1/assets/[id]/complete/route.ts',
  ]) {
    const route = read(file);
    assert.match(route, /requestLeaseToken = start\.leaseToken/, file);
    assert.match(route, /completeAgentRequest\(requestId, \d+, requestLeaseToken\)/, file);
    assert.match(route, /failAgentRequest\(requestId, code, status, requestLeaseToken\)/, file);
  }
});

test('admin JSON import authenticates before reading the body', () => {
  const route = read('src/app/api/admin/ingestion/import/route.ts');
  assert.ok(route.indexOf('verifyAdmin(request)') < route.indexOf('request.text()'));
  assert.match(route, /validateIngestionSubmission/);
  assert.match(route, /persistAgentSubmission/);
});

test('source and credential administration authenticate and audit mutations', () => {
  const sourceCreate = read('src/app/api/admin/ingestion/sources/route.ts');
  const sourceUpdate = read('src/app/api/admin/ingestion/sources/[id]/route.ts');
  const credentialCreate = read('src/app/api/admin/ingestion/credentials/route.ts');
  const credentialRevoke = read('src/app/api/admin/ingestion/credentials/[id]/route.ts');
  assert.ok(sourceCreate.indexOf('verifyAdmin(request)') < sourceCreate.indexOf('request.json()'));
  assert.ok(sourceUpdate.indexOf('verifyAdmin(request)') < sourceUpdate.indexOf('request.json()'));
  assert.ok(
    credentialCreate.indexOf('verifyAdmin(request)') < credentialCreate.indexOf('request.json()'),
  );
  assert.ok(
    credentialRevoke.indexOf('verifyAdmin(request)') < credentialRevoke.indexOf('request.json()'),
  );
  assert.match(sourceCreate, /ingestion_source\.created/);
  assert.match(sourceUpdate, /ingestion_source\.updated/);
});
