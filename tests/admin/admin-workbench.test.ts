import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

function read(relativePath: string) {
  return readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');
}

test('/admin layout 在渲染管理数据前执行服务端管理员鉴权', () => {
  const layout = read('src/app/admin/layout.tsx');
  const guard = read('src/app/admin/require-admin.ts');
  assert.match(layout, /await requireAdmin\(['"]\/admin['"]\)/);
  assert.match(guard, /await verifyAdmin\(/);
  assert.match(guard, /if \(!admin\) redirect\(['"]\/['"]\)/);
});

test('桌面和移动用户菜单只为 ADMIN 显示管理工作台入口', () => {
  for (const file of ['src/components/auth/UserMenu.tsx', 'src/components/layout/MobileNav.tsx']) {
    const source = read(file);
    assert.match(source, /user\.role === ['"]ADMIN['"]/);
    assert.match(source, /href=['"]\/admin['"]/);
  }
});

test('Dashboard 指标来自 ingestion 数据模型且不含硬编码模拟值', () => {
  const source = read('src/app/admin/dashboard-data.ts');
  assert.match(source, /prisma\.ingestionDraft\.count/);
  assert.match(source, /prisma\.ingestionAsset\.count/);
  assert.match(source, /prisma\.ingestionSource\.count/);
  assert.match(source, /prisma\.ingestionRun\.findMany/);
  assert.doesNotMatch(source, /mock|placeholder|Math\.random/i);
});

test('草稿保存和状态接口先鉴权，并通过乐观锁服务写入', () => {
  const draftRoute = read('src/app/api/admin/ingestion/drafts/[id]/route.ts');
  const transitionRoute = read('src/app/api/admin/ingestion/drafts/[id]/transition/route.ts');
  const service = read('src/lib/ingestion/draft-service.ts');

  for (const source of [draftRoute, transitionRoute]) {
    assert.ok(source.indexOf('verifyAdmin(request)') < source.indexOf('request.json()'));
  }
  assert.match(service, /where:\s*\{ id: draftId, version: input\.version \}/);
  assert.match(service, /IngestionDraftRevision\.create|ingestionDraftRevision\.create/);
  assert.match(service, /ingestionAudit\.create/);
  assert.match(service, /Serializable/);
});

test('review inbox and detail editor use persisted ingestion data', () => {
  const inbox = read('src/app/admin/review/page.tsx');
  const detail = read('src/app/admin/review/[id]/page.tsx');
  const editor = read('src/components/admin/ingestion/DraftEditor.tsx');
  assert.match(inbox, /prisma\.ingestionDraft\.findMany/);
  assert.match(detail, /prisma\.ingestionDraft\.findUnique/);
  assert.match(editor, /api\/admin\/ingestion\/drafts\/\$\{draft\.id\}/);
  assert.match(editor, /editorRelatedContent/);
  assert.doesNotMatch(inbox, /AdminEmptyState/);
});

test('review inbox supports platform, AI target fallback, cards, and direct draft links', () => {
  const dashboard = read('src/app/admin/page.tsx');
  const inbox = read('src/app/admin/review/page.tsx');
  const filters = read('src/components/admin/ingestion/ReviewFilters.tsx');
  const list = read('src/components/admin/ingestion/InboxList.tsx');

  assert.match(dashboard, /href=\{`\/admin\/review\/\$\{draft\.id\}`\}/);
  assert.match(inbox, /targetType: null, aiTargetType: targetType/);
  assert.match(inbox, /originalPlatform: platform/);
  assert.match(inbox, /source:\s*\{ platform \}/);
  assert.match(filters, /name="platform"/);
  assert.match(filters, /name="view"/);
  assert.match(list, /view === ['"]cards['"]/);
  assert.match(list, /toggleAll/);
});

test('draft editor saves only changed fields and exposes a private publication preview', () => {
  const editor = read('src/components/admin/ingestion/DraftEditor.tsx');
  const preview = read('src/app/admin/review/[id]/preview/page.tsx');
  const service = read('src/lib/ingestion/draft-service.ts');

  assert.match(editor, /if \(value !== initial\[field\]\) payload\[field\] = value/);
  assert.match(editor, /Object\.keys\(payload\)\.length === 1/);
  assert.match(editor, /\/admin\/review\/\$\{draftId\}\/preview/);
  assert.match(preview, /resolveDraftFields\(draft\)/);
  assert.match(preview, /此页面不会创建正式内容或公开候选素材/);
  assert.match(service, /parseHongKongDateTime\(value\)/);
});

test('asset review is admin-only, versioned, and audited', () => {
  const route = read('src/app/api/admin/ingestion/drafts/[id]/assets/[assetId]/route.ts');
  const service = read('src/lib/ingestion/asset-service.ts');
  assert.ok(route.indexOf('verifyAdmin(request)') < route.indexOf('request.json()'));
  assert.match(service, /draftVersion/);
  assert.match(service, /version:\s*\{ increment: 1 \}/);
  assert.match(service, /ASSET_REVIEWED/);
  assert.match(service, /\['PROMOTING', 'PROMOTED'\]/);
});

test('source management persists administrator-confirmed official source status', () => {
  const service = read('src/lib/ingestion/source-service.ts');
  const component = read('src/components/admin/ingestion/SourceOperations.tsx');
  const schema = read('prisma/schema.prisma');
  assert.match(schema, /isOfficial\s+Boolean\s+@default\(false\)/);
  assert.match(service, /isOfficial: input\.isOfficial === true/);
  assert.match(service, /typeof input\.isOfficial !== 'boolean'/);
  assert.match(component, /name="isOfficial"/);
  for (const field of ['name', 'platform', 'method', 'sourceUrl', 'feedUrl', 'keywords']) {
    assert.match(component, new RegExp(`name=["']${field}["']`));
  }
  assert.match(component, /keywords: String\(form\.get\(['"]keywords['"]\)/);
});

test('publish endpoint requires admin and uses the idempotent publication service', () => {
  const route = read('src/app/api/admin/ingestion/drafts/[id]/publish/route.ts');
  const service = read('src/lib/ingestion/publication/service.ts');
  assert.ok(route.indexOf('verifyAdmin(request)') < route.indexOf('request.json()'));
  assert.match(route, /publishDraft\(/);
  assert.match(service, /publicationKey/);
  assert.match(service, /IngestionPublicationStatus\.PUBLISHED/);
  assert.match(service, /TransactionIsolationLevel\.Serializable/);
  assert.match(service, /STALE_PUBLICATION_MS/);
  assert.match(service, /STALE_CLAIM/);
});

test('集中审计页面只读查询审计表并支持枚举筛选与分页', () => {
  const navigation = read('src/components/admin/admin-navigation.ts');
  const page = read('src/app/admin/audit/page.tsx');

  assert.match(navigation, /href: ['"]\/admin\/audit['"]/);
  assert.match(page, /prisma\.ingestionAudit\.findMany/);
  assert.match(page, /IngestionAuditAction/);
  assert.match(page, /IngestionActorType/);
  assert.match(page, /skip: \(page - 1\) \* PAGE_SIZE/);
  assert.match(page, /take: PAGE_SIZE/);
  assert.doesNotMatch(page, /ingestionAudit\.(create|update|delete)/);
});
