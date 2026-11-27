import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildStableSlug,
  createPublicationKey,
  normalizeTags,
  parseRelationSuggestions,
  resolveDraftFields,
  selectPublishableAssets,
} from '../../src/lib/ingestion/publication/helpers';

test('发布键和 slug 对同一草稿保持稳定且可处理冲突', () => {
  assert.equal(createPublicationKey('draft-1', 'NEWS_ARTICLE'), 'draft:draft-1:news_article');
  const first = buildStableSlug({
    title: '張智霖 專訪',
    draftId: 'draft-1',
    targetType: 'INTERVIEW',
    publishedAt: new Date('2026-11-27T00:00:00Z'),
  });
  const second = buildStableSlug({
    title: '張智霖 專訪',
    draftId: 'draft-1',
    targetType: 'INTERVIEW',
    publishedAt: new Date('2026-11-27T00:00:00Z'),
    existingSlugs: [first],
  });
  assert.match(first, /^interview-20261127-[a-f0-9]{8}$/);
  assert.equal(second, `${first}-2`);
});

test('发布字段优先采用人工值并回退 AI/原文', () => {
  const result = resolveDraftFields({
    originalTitle: '原始标题',
    originalContent: '原始正文',
    originalSourceName: '原始来源',
    originalUrl: 'https://example.com/original',
    originalPublishedAt: null,
    collectedAt: new Date('2026-11-27T12:00:00Z'),
    aiTitle: 'AI 标题',
    aiSummary: 'AI 摘要',
    aiContent: 'AI 正文',
    aiTags: ['采访', '采访'],
    editorTitle: '人工标题',
    editorSummary: null,
    editorContent: '人工正文',
    editorSourceName: '人工来源',
    editorOriginalUrl: null,
    editorPublishedAt: new Date('2026-11-26T12:00:00Z'),
    editorTags: ['独家', ' 独家 '],
  });
  assert.equal(result.title, '人工标题');
  assert.equal(result.summary, 'AI 摘要');
  assert.equal(result.content, '人工正文');
  assert.equal(result.sourceName, '人工来源');
  assert.deepEqual(result.tags, ['独家']);
});

test('只有已晋升且明确允许的素材可以进入正式内容', () => {
  assert.deepEqual(
    selectPublishableAssets([
      {
        id: 'asset-1',
        type: 'IMAGE',
        status: 'PROMOTED',
        authorization: 'ALLOWED',
        promotedMediaId: 'media-1',
        isCover: true,
        sortOrder: 1,
      },
      {
        id: 'asset-2',
        type: 'IMAGE',
        status: 'PENDING',
        authorization: 'UNKNOWN',
        promotedMediaId: null,
        isCover: false,
        sortOrder: 2,
      },
    ]).map((asset) => asset.id),
    ['asset-1'],
  );
  assert.throws(
    () =>
      selectPublishableAssets([
        {
          id: 'asset-3',
          type: 'IMAGE',
          status: 'APPROVED',
          authorization: 'UNKNOWN',
          promotedMediaId: null,
          isCover: false,
          sortOrder: 0,
        },
      ]),
    /not been promoted/,
  );
  assert.throws(
    () =>
      selectPublishableAssets([
        {
          id: 'asset-4',
          type: 'IMAGE',
          status: 'PROMOTED',
          authorization: 'UNKNOWN',
          promotedMediaId: 'media-4',
          isCover: false,
          sortOrder: 0,
        },
      ]),
    /authorization/,
  );
});

test('关系建议只保留白名单目标和关系类型', () => {
  assert.deepEqual(
    parseRelationSuggestions([
      { targetType: 'performance', targetId: 'p1', relationType: 'related' },
      { targetType: 'user', targetId: 'u1', relationType: 'owner' },
      { targetType: 'performance', targetId: 'p1', relationType: 'related' },
    ]),
    [
      {
        targetType: 'performance',
        targetId: 'p1',
        relationType: 'related',
        note: undefined,
        sortOrder: 0,
      },
    ],
  );
  assert.deepEqual(normalizeTags([' 采访 ', '采访', '', '活动']), ['采访', '活动']);
});
