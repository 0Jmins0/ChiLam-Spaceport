import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

function read(relativePath: string) {
  return readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');
}

test('审核编辑器使用结构化关系选择器并限制目标类型', () => {
  const editor = read('src/components/admin/ingestion/DraftEditor.tsx');
  const selector = read('src/components/admin/ingestion/DraftRelationSelector.tsx');
  const searchRoute = read('src/app/api/admin/content-search/route.ts');
  const service = read('src/lib/ingestion/draft-service.ts');

  assert.match(editor, /DraftRelationSelector/);
  assert.doesNotMatch(editor, /name="editorRelatedContent"/);
  for (const target of [
    'production',
    'performance',
    'endorsement',
    'livestream',
    'album',
    'magazine',
    'interview',
    'news_article',
    'social_post',
  ]) {
    assert.match(selector, new RegExp(`'${target}'`));
  }
  assert.match(selector, /api\/admin\/content-search/);
  assert.match(selector, /relationType/);
  assert.match(selector, /sortOrder/);
  assert.match(selector, /note/);
  assert.match(searchRoute, /type === 'news_article'/);
  assert.match(searchRoute, /type === 'social_post'/);
  assert.match(searchRoute, /q\.length > 200/);
  assert.match(searchRoute, /new Set\(requestedTypes\.filter\(isAllowedContentType\)\)/);
  assert.match(service, /Unsupported relation targetType/);
});

test('Interview 元数据、人工核实状态和素材版权字段分别持久化', () => {
  const schema = read('prisma/schema.prisma');
  const migration = read(
    'prisma/migrations/20261128193000_add_ingestion_editor_metadata/migration.sql',
  );
  const editor = read('src/components/admin/ingestion/DraftEditor.tsx');
  const metadataEditor = read('src/components/admin/ingestion/InterviewMetadataEditor.tsx');
  const draftService = read('src/lib/ingestion/draft-service.ts');
  const assetEditor = read('src/components/admin/ingestion/AssetReviewList.tsx');
  const assetService = read('src/lib/ingestion/asset-service.ts');
  const publicationService = read('src/lib/ingestion/publication/service.ts');

  assert.match(schema, /enum IngestionVerificationStatus/);
  assert.match(schema, /editorMetadata\s+Json\?/);
  assert.match(schema, /verificationStatus\s+IngestionVerificationStatus/);
  assert.match(migration, /ADD COLUMN "editor_metadata" JSONB/);
  assert.match(migration, /ADD COLUMN "verification_status"/);
  assert.match(editor, /name="verificationStatus"/);
  assert.match(editor, /InterviewMetadataEditor/);
  for (const field of ['mediaType', 'host', 'location', 'duration', 'embedUrl']) {
    assert.match(metadataEditor, new RegExp(field));
  }
  assert.match(draftService, /customOverrides\.push\('metadata'\)/);
  assert.match(draftService, /customOverrides\.push\('verificationStatus'\)/);
  assert.match(publicationService, /draft\.editorMetadata, draft\.rawPayload/);
  assert.match(publicationService, /parseRelationSuggestions\(draft\.editorRelatedContent\)/);
  assert.doesNotMatch(publicationService, /editorRelatedContent \?\? draft\.aiRelatedContent/);
  assert.match(editor, /targetType: draft\.targetType \?\? draft\.aiTargetType \?\? ''/);
  for (const field of ['sourceName', 'author', 'copyrightNotice', 'authorizationNote']) {
    assert.match(assetEditor, new RegExp(`name="${field}"`));
    assert.match(assetService, new RegExp(field));
  }
  assert.doesNotMatch(assetEditor, /authorizationNote \|\| asset\.copyrightNotice/);
});

test('批准并发布仍为单一主操作且保留版本参数', () => {
  const editor = read('src/components/admin/ingestion/DraftEditor.tsx');
  const publishRoute = read('src/app/api/admin/ingestion/drafts/[id]/publish/route.ts');
  assert.match(editor, /批准并发布|\\u6279\\u51c6\\u5e76\\u53d1\\u5e03/);
  assert.match(editor, /JSON\.stringify\(\{ version \}\)/);
  assert.match(publishRoute, /transitionIngestionDraft/);
  assert.match(publishRoute, /publishDraft/);
});
