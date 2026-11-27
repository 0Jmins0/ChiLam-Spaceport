import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ACQUISITION_ALLOWED_MIME_TYPES,
  ACQUISITION_MAX_BYTES,
  acquisitionResultMatches,
  parseAcquisitionCompletion,
} from '../../src/lib/ingestion/acquisition-validation';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const read = (relativePath: string) =>
  readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');

const validCompletion = {
  success: true,
  leaseExpiresAt: '2026-11-27T15:30:00.000Z',
  localCacheKey: 'assets/draft-1/photo.webp',
  sha256: 'a'.repeat(64),
  mimeType: 'image/webp',
  fileSize: 1024,
  width: 1200,
  height: 800,
  ai: {
    category: 'EVENT',
    isRelevant: true,
    confidence: 0.92,
    notes: '',
    model: 'qwen3.5:4b',
    processedAt: '2026-11-27T15:20:00+08:00',
  },
};

test('asset acquisition completion enforces cache, image and AI bounds', () => {
  const parsed = parseAcquisitionCompletion(validCompletion);
  assert.equal(parsed.success, true);
  assert.equal(ACQUISITION_MAX_BYTES, 20_971_520);
  assert.deepEqual(ACQUISITION_ALLOWED_MIME_TYPES, [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
  ]);

  for (const invalid of [
    { ...validCompletion, localCacheKey: '../photo.webp' },
    { ...validCompletion, sha256: 'not-a-digest' },
    { ...validCompletion, mimeType: 'image/svg+xml' },
    { ...validCompletion, fileSize: ACQUISITION_MAX_BYTES + 1 },
    { ...validCompletion, width: 0 },
    { ...validCompletion, height: 50_001 },
    { ...validCompletion, ai: { ...validCompletion.ai, confidence: 1.1 } },
    { ...validCompletion, ai: { ...validCompletion.ai, category: 'UNKNOWN' } },
    { ...validCompletion, ai: { ...validCompletion.ai, model: 'm'.repeat(121) } },
    { ...validCompletion, ai: { ...validCompletion.ai, notes: 'n'.repeat(1001) } },
    { ...validCompletion, unexpected: true },
    { ...validCompletion, ai: { ...validCompletion.ai, unexpected: true } },
  ]) {
    assert.throws(() => parseAcquisitionCompletion(invalid));
  }
});

test('admin acquisition requires authentication, editability and explicit authorization', () => {
  const route = read('src/app/api/admin/ingestion/drafts/[id]/assets/[assetId]/acquire/route.ts');
  const service = read('src/lib/ingestion/acquisition-service.ts');
  assert.ok(route.indexOf('verifyAdmin(request)') < route.indexOf('request.json()'));
  assert.match(service, /canEditDraft/);
  assert.match(service, /IngestionAssetStatus\.APPROVED/);
  assert.match(service, /IngestionAssetAuthorization\.ALLOWED/);
  assert.match(service, /IngestionAssetType\.IMAGE/);
  assert.match(service, /hasCompleteLocalCache/);
  assert.match(service, /IngestionAssetAcquisitionStatus\.FAILED/);
  assert.match(service, /asset_acquisition\.requested/);
});

test('agent acquisition authenticates before parsing and binds exact credential lease', () => {
  const route = read('src/app/api/agent/v1/assets/[id]/acquire/route.ts');
  const service = read('src/lib/ingestion/acquisition-service.ts');
  assert.match(route, /INGESTION_AGENT_ENABLED/);
  assert.match(route, /verifyAgentRequest\(request, 'assets'\)/);
  assert.ok(route.indexOf("verifyAgentRequest(request, 'assets')") < route.indexOf('JSON.parse'));
  assert.match(route, /asset-acquire-v1/);
  assert.match(service, /acquisitionCredentialId !== credentialId/);
  assert.match(service, /acquisitionLeaseExpiresAt\?\.toISOString\(\) === input\.leaseExpiresAt/);
  assert.match(service, /acquisitionLeaseExpiresAt <= new Date\(\)/);
  assert.match(service, /Completed acquisition is not owned by this credential/);
  assert.match(service, /acquisitionResultMatches\(asset\.acquisitionStatus, input\.success\)/);
  assert.match(service, /MAX_ACQUISITION_ATTEMPTS = 5/);
  assert.match(service, /TransactionIsolationLevel\.Serializable/);
  assert.match(service, /current\.status !== IngestionAssetStatus\.APPROVED/);
  assert.match(service, /current\.authorization !== IngestionAssetAuthorization\.ALLOWED/);
  assert.match(service, /current\.type !== IngestionAssetType\.IMAGE/);
});

test('completion payloads reject unknown fields and require result-type idempotency', () => {
  assert.throws(
    () => parseAcquisitionCompletion({ ...validCompletion, extra: 'not allowed' }),
    /not allowed/,
  );
  assert.throws(
    () =>
      parseAcquisitionCompletion({
        ...validCompletion,
        ai: { ...validCompletion.ai, extra: 'not allowed' },
      }),
    /not allowed/,
  );
  assert.equal(acquisitionResultMatches('READY', true), true);
  assert.equal(acquisitionResultMatches('READY', false), false);
  assert.equal(acquisitionResultMatches('FAILED', false), true);
  assert.equal(acquisitionResultMatches('FAILED', true), false);
  const service = read('src/lib/ingestion/acquisition-service.ts');
  assert.match(service, /acquisitionResultMatches/);
});

test('command polling prioritizes acquisition before promotion', () => {
  const route = read('src/app/api/agent/v1/commands/route.ts');
  assert.match(route, /getNextAcquisitionCommand/);
  assert.match(route, /getNextPromotionCommand/);
  assert.ok(route.indexOf('getNextAcquisitionCommand') < route.indexOf('getNextPromotionCommand'));
  const service = read('src/lib/ingestion/acquisition-service.ts');
  assert.match(service, /type: 'ACQUIRE_ASSET'/);
  assert.match(service, /sourceUrl: asset\.originalUrl/);
  assert.match(service, /originalPageUrl/);
  assert.match(service, /maxBytes: ACQUISITION_MAX_BYTES/);
  assert.match(service, /allowedMimeTypes/);
});

test('review editing locks active acquisition and UI only offers authorized image download', () => {
  const assetService = read('src/lib/ingestion/asset-service.ts');
  const component = read('src/components/admin/ingestion/AssetReviewList.tsx');
  assert.match(assetService, /IngestionAssetAcquisitionStatus\.QUEUED/);
  assert.match(assetService, /IngestionAssetAcquisitionStatus\.ACQUIRING/);
  assert.match(component, /asset\.authorization === 'ALLOWED'/);
  assert.match(component, /asset\.type === 'IMAGE'/);
  assert.match(component, /!asset\.localObjectKey/);
  assert.match(component, /\['NOT_REQUESTED', 'FAILED'\]/);
  assert.match(component, /\/acquire`/);
  assert.match(component, /acquisitionError/);
  assert.match(component, /acquisitionStatus/);
});
