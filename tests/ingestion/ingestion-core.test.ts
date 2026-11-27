import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DRAFT_STATUSES,
  addManualOverrides,
  assertDraftTransition,
  canEditDraft,
  canPublishDraft,
  createDraftIdempotencyKey,
  mergeAiSuggestion,
  normalizeIngestionUrl,
  resolveDraftValue,
} from '../../src/lib/ingestion';
import {
  formatHongKongDateTimeLocal,
  parseHongKongDateTime,
} from '../../src/lib/ingestion/hong-kong-time';

test('草稿状态机区分审核通过、发布中和发布成功', () => {
  assert.doesNotThrow(() =>
    assertDraftTransition(DRAFT_STATUSES.IN_REVIEW, DRAFT_STATUSES.APPROVED),
  );
  assert.doesNotThrow(() =>
    assertDraftTransition(DRAFT_STATUSES.APPROVED, DRAFT_STATUSES.PUBLISHING),
  );
  assert.doesNotThrow(() =>
    assertDraftTransition(DRAFT_STATUSES.PUBLISHING, DRAFT_STATUSES.PUBLISHED),
  );
  assert.throws(
    () => assertDraftTransition(DRAFT_STATUSES.PENDING, DRAFT_STATUSES.PUBLISHED),
    /不允许/,
  );
  assert.equal(canEditDraft(DRAFT_STATUSES.PUBLISHED), false);
  assert.equal(canPublishDraft(DRAFT_STATUSES.APPROVED), true);
  assert.equal(canPublishDraft(DRAFT_STATUSES.PUBLISH_FAILED), true);
});

test('人工字段优先于 AI，后续 AI 结果不能覆盖人工修正', () => {
  const overrides = addManualOverrides([], { title: '人工标题', tags: ['采访'] });
  assert.deepEqual(overrides, ['title', 'tags']);
  assert.equal(resolveDraftValue('人工标题', 'AI 标题'), '人工标题');
  assert.equal(resolveDraftValue(null, 'AI 标题'), 'AI 标题');

  const merged = mergeAiSuggestion(
    { title: '旧 AI 标题', summary: '旧摘要' },
    { title: '新 AI 标题', summary: '新摘要' },
    overrides,
  );
  assert.deepEqual(merged, { title: '旧 AI 标题', summary: '新摘要' });
});

test('URL 规范化移除追踪参数并稳定排序', () => {
  assert.equal(
    normalizeIngestionUrl('HTTPS://Example.COM:443/news//item/?utm_source=x&b=2&a=1#part'),
    'https://example.com/news/item?a=1&b=2',
  );
  assert.throws(() => normalizeIngestionUrl('file:///etc/passwd'), /HTTP/);
  assert.throws(() => normalizeIngestionUrl('https://user:pass@example.com/a'), /userinfo/);
});

test('幂等键优先使用外部内容 ID 并保持稳定', () => {
  const first = createDraftIdempotencyKey({
    sourceKey: 'mingpao',
    externalContentId: 'article-123',
    normalizedUrl: 'https://example.com/a',
  });
  const second = createDraftIdempotencyKey({
    sourceKey: 'mingpao',
    externalContentId: 'article-123',
    normalizedUrl: 'https://example.com/changed',
  });
  assert.equal(first, second);
  assert.equal(first.length, 64);
  assert.throws(() => createDraftIdempotencyKey({ sourceKey: 'mingpao' }), /稳定内容标识/);
});

test('发布时间输入固定按 Asia/Hong_Kong 解释并稳定往返', () => {
  const parsed = parseHongKongDateTime('2026-11-28T09:15');
  assert.equal(parsed.toISOString(), '2026-11-28T01:15:00.000Z');
  assert.equal(formatHongKongDateTimeLocal(parsed), '2026-11-28T09:15');
  assert.equal(formatHongKongDateTimeLocal('2026-11-27T18:30:00.000Z'), '2026-11-28T02:30');
});

test('香港发布时间拒绝无效日历日期', () => {
  assert.throws(() => parseHongKongDateTime('2026-02-30T12:00'), /发布时间格式无效/);
  assert.throws(() => parseHongKongDateTime('not-a-date'), /发布时间格式无效/);
});
