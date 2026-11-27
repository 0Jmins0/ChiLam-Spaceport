import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import example from '../../contracts/ingestion-v1.example.json';
import { validateIngestionSubmission } from '../../src/lib/agent/validate';
import { generateIngestionAssetKey } from '../../src/lib/r2';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const read = (relativePath: string) =>
  readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');

test('ingestion asset keys are deterministic and content-addressed', () => {
  const digest = 'a'.repeat(64);
  assert.equal(
    generateIngestionAssetKey('draft-1', 'asset-1', 'image/jpeg', digest),
    `images/ingestion/draft-1/asset-1-${digest.slice(0, 16)}.jpg`,
  );
  assert.throws(
    () => generateIngestionAssetKey('draft-1', 'asset-1', 'image/jpeg', 'invalid'),
    /SHA-256/,
  );
});

test('local cache keys are opaque relative identifiers', () => {
  assert.equal(validateIngestionSubmission(example).success, true);
  for (const localCacheKey of [
    '../secret.jpg',
    'assets/../secret.jpg',
    '/absolute.jpg',
    'C:/secret.jpg',
    'assets\\secret.jpg',
    'assets//secret.jpg',
  ]) {
    const invalid = validateIngestionSubmission({
      ...example,
      assets: [{ ...example.assets[0], localCacheKey }],
    });
    assert.equal(invalid.success, false, localCacheKey);
    if (!invalid.success) {
      assert.ok(invalid.issues.some((issue) => issue.path.endsWith('/localCacheKey')));
    }
  }
});

test('promotion requires admin approval and verifies R2 before creating Media', () => {
  const service = read('src/lib/ingestion/promotion-service.ts');
  assert.match(service, /IngestionAssetAuthorization\.ALLOWED/);
  assert.match(service, /IngestionAssetStatus\.APPROVED/);
  assert.match(service, /headFile\(asset\.promotionObjectKey\)/);
  assert.ok(
    service.indexOf('headFile(asset.promotionObjectKey)') < service.indexOf('tx.media.create'),
  );
  assert.match(service, /deleteFile\(asset\.promotionObjectKey\)/);
  assert.match(service, /TransactionIsolationLevel\.Serializable/);
  assert.match(service, /ASSET_PROMOTED/);
  assert.match(service, /promotionLeaseExpiresAt\.toISOString\(\) !== input\.leaseExpiresAt/);
  assert.match(service, /asset_promotion\.lease_expired/);
  assert.match(service, /Completed promotion is not owned by this credential/);
});

test('promotion endpoints authenticate before reading or mutating data', () => {
  const adminRoute = read(
    'src/app/api/admin/ingestion/drafts/[id]/assets/[assetId]/promote/route.ts',
  );
  const commandRoute = read('src/app/api/agent/v1/commands/route.ts');
  const completionRoute = read('src/app/api/agent/v1/assets/[id]/complete/route.ts');

  assert.ok(adminRoute.indexOf('verifyAdmin(request)') < adminRoute.indexOf('request.json()'));
  for (const route of [commandRoute, completionRoute]) {
    assert.match(route, /INGESTION_AGENT_ENABLED/);
    assert.match(route, /verifyAgentRequest\(request, 'assets'\)/);
    assert.match(route, /beginAgentRequest/);
  }
  assert.ok(
    completionRoute.indexOf("verifyAgentRequest(request, 'assets')") <
      completionRoute.indexOf('JSON.parse'),
  );
});

test('admin review UI exposes explicit promotion and status refresh actions', () => {
  const component = read('src/components/admin/ingestion/AssetReviewList.tsx');
  assert.match(component, /\/promote`/);
  assert.match(component, /router\.refresh\(\)/);
  assert.match(component, /authorization === 'ALLOWED'/);
  assert.match(component, /PROMOTION_FAILED/);
});
