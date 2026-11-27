import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import example from '../../contracts/ingestion-v1.example.json';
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
  assert.match(service, /targetType: null/);
  assert.match(service, /aiTitle: draft\.aiTitle/);
  assert.match(service, /aiCategory: draft\.aiCategory/);
  assert.match(service, /aiModel: draft\.aiModel/);
  assert.match(service, /ingestionAsset\.create/);
  assert.doesNotMatch(service, /media\.create/);
  assert.ok(auth.indexOf('verifyAgentSignature') < auth.indexOf("scope: 'agent-api-credential'"));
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
