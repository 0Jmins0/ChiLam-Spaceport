import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AdminNotificationType } from '../../src/generated/prisma/client';
import {
  getHongKongDayWindow,
  limitDailyDigestReportPayload,
  normalizeDailyDigestExternalUrl,
  normalizeNotificationInput,
  type DailyDigestReport,
} from '../../src/lib/admin-notifications';

const projectRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

function read(relativePath: string) {
  return readFileSync(path.join(projectRoot, ...relativePath.split('/')), 'utf8');
}

test('通知输入规范化限制空字段和外部 actionUrl', () => {
  const normalized = normalizeNotificationInput({
    type: AdminNotificationType.REVIEW_BACKLOG,
    title: '  待审核积压  ',
    message: '  当前有待审核草稿  ',
    dedupeKey: '  backlog:2026-11-27  ',
    actionUrl: '/admin/review',
  });
  assert.equal(normalized.title, '待审核积压');
  assert.equal(normalized.dedupeKey, 'backlog:2026-11-27');
  assert.throws(
    () =>
      normalizeNotificationInput({
        type: AdminNotificationType.REVIEW_BACKLOG,
        title: '测试',
        message: '测试',
        dedupeKey: 'test',
        actionUrl: 'https://example.com',
      }),
    /站内相对路径/,
  );
});

test('香港日界线生成固定 UTC+8 的自然日窗口', () => {
  const window = getHongKongDayWindow(new Date('2026-11-27T20:30:00.000Z'));
  assert.equal(window.dateKey, '2026-11-28');
  assert.equal(window.start.toISOString(), '2026-11-27T16:00:00.000Z');
  assert.equal(window.end.toISOString(), '2026-11-28T16:00:00.000Z');
});

test('notifyActiveAdmins 仅选择活跃 ADMIN 并依赖唯一键去重', () => {
  const source = read('src/lib/admin-notifications.ts');
  assert.match(source, /role:\s*UserRole\.ADMIN,\s*isActive:\s*true/);
  assert.match(source, /adminNotification\.createMany/);
  assert.match(source, /skipDuplicates:\s*true/);
  assert.match(source, /recipientId:\s*recipient\.id/);
  assert.match(source, /dedupeKey:\s*normalized\.dedupeKey/);
});

test('所有通知读取和已读更新都按当前 recipientId 隔离', () => {
  const source = read('src/lib/admin-notifications.ts');
  assert.match(source, /recipientId,\s*readAt:\s*null/);
  assert.match(source, /id:\s*notificationId,\s*recipientId/);
  assert.match(source, /id:\s*\{ in: ids \},\s*recipientId/);
  assert.match(source, /where:\s*\{ recipientId, readAt: null/);
});

test('通知页面和 API 在读取或解析正文前执行管理员鉴权', () => {
  const page = read('src/app/admin/notifications/page.tsx');
  assert.match(page, /await requireAdmin\(['"]\/admin\/notifications['"]\)/);

  for (const relativePath of [
    'src/app/api/admin/notifications/route.ts',
    'src/app/api/admin/notifications/[id]/route.ts',
    'src/app/api/admin/notifications/unread-count/route.ts',
    'src/app/api/admin/notifications/digest/route.ts',
  ]) {
    const route = read(relativePath);
    assert.match(route, /await verifyAdmin\(request\)/);
    assert.match(route, /if \(!admin\)/);
    const jsonIndex = route.indexOf('request.json()');
    if (jsonIndex >= 0) assert.ok(route.indexOf('verifyAdmin(request)') < jsonIndex);
  }
});

test('通知筛选拒绝非法类型且分页值必须为安全正整数', () => {
  const route = read('src/app/api/admin/notifications/route.ts');
  const service = read('src/lib/admin-notifications.ts');
  assert.match(route, /rawType && !type/);
  assert.match(route, /通知类型无效/);
  assert.match(service, /Number\.isSafeInteger\(rawPage\)/);
  assert.match(service, /Number\.isSafeInteger\(rawPageSize\)/);
});

test('采集和发布流程触发真实事件通知且通知失败不回滚主事务', () => {
  const ingestion = read('src/lib/agent/ingest-service.ts');
  const publication = read('src/lib/ingestion/publication/service.ts');
  assert.match(ingestion, /EXCLUSIVE_DRAFT/);
  assert.match(ingestion, /OFFICIAL_DRAFT/);
  assert.match(ingestion, /isOfficial/);
  assert.match(ingestion, /SOURCE_FAILURE/);
  assert.match(ingestion, /REVIEW_BACKLOG/);
  assert.match(ingestion, /dispatchIngestionNotifications\(submission, result\)\.catch/);
  assert.match(publication, /PUBLISH_FAILURE/);
  assert.match(publication, /notifyActiveAdmins\(/);
});

test('日报只读取真实 ingestion 数据并使用每日去重键', () => {
  const source = read('src/lib/admin-notifications.ts');
  assert.match(source, /ingestionDraft\.count/);
  assert.match(source, /ingestionAsset\.count/);
  assert.match(source, /ingestionRun\.count/);
  assert.match(source, /dedupeKey:\s*`daily-digest:\$\{summary\.dateKey\}`/);
  assert.doesNotMatch(source, /Math\.random|mock|placeholder/i);
});

test('日报外链仅保留 http 和 https URL', () => {
  assert.equal(
    normalizeDailyDigestExternalUrl(' https://news.example.com/story?id=1 '),
    'https://news.example.com/story?id=1',
  );
  assert.equal(
    normalizeDailyDigestExternalUrl('http://example.com/item'),
    'http://example.com/item',
  );
  assert.equal(normalizeDailyDigestExternalUrl('javascript:alert(1)'), null);
  assert.equal(normalizeDailyDigestExternalUrl('data:text/html,test'), null);
  assert.equal(normalizeDailyDigestExternalUrl('https://user:secret@example.com/item'), null);
  assert.equal(normalizeDailyDigestExternalUrl('/relative/path'), null);
});

test('日报 metadata 限制每组条数、总条数和序列化体积', () => {
  const sectionKeys = [
    'exclusiveInterviews',
    'officialAndSocial',
    'latestNews',
    'industryUpdates',
    'mediaAssets',
    'unverifiedLeads',
    'duplicatesAndBackfill',
    'sourceCoverage',
  ] as const;
  const report: DailyDigestReport = {
    schemaVersion: '1.0',
    dateKey: '2026-11-28',
    generatedAt: '2026-11-28T04:00:00.000Z',
    summary: {
      dateKey: '2026-11-28',
      addedToday: 80,
      pendingReview: 12,
      exclusiveDrafts: 3,
      candidateAssets: 20,
      publishedToday: 2,
      publishFailures: 1,
      sourceFailures: 1,
    },
    channelCoverage: {
      configuredSources: 20,
      enabledSources: 18,
      sourcesSucceededToday: 12,
      sourcesFailedToday: 2,
      latestSuccessAt: '2026-11-28T03:00:00.000Z',
    },
    sections: sectionKeys.map((key) => ({
      key,
      title: key,
      description: '真实数据库分组',
      total: 10,
      truncated: false,
      items: Array.from({ length: 10 }, (_, index) => ({
        id: `${key}-${index}`,
        kind: 'DRAFT' as const,
        title: `真实标题 ${index}`,
        sourceName: '真实来源',
        sourceUrl: `https://example.com/${key}/${index}`,
        originalPublishedAt: '2026-11-28T01:00:00.000Z',
        collectedAt: '2026-11-28T02:00:00.000Z',
        summary: '摘要'.repeat(2_000),
        classification: '新闻',
        target: 'NEWS_ARTICLE',
        reviewStatus: 'PENDING',
        platform: 'WEB',
        adminUrl: `/admin/review/${key}-${index}`,
      })),
    })),
    limits: {
      maxItemsPerSection: 4,
      maxTotalItems: 32,
      maxPayloadBytes: 48_000,
      payloadBytes: 0,
      payloadTruncated: false,
    },
  };

  const limited = limitDailyDigestReportPayload(report);
  assert.ok(limited.sections.every((section) => section.items.length <= 4));
  assert.ok(limited.sections.reduce((sum, section) => sum + section.items.length, 0) <= 32);
  assert.ok(limited.limits.payloadBytes <= 48_000);
  assert.equal(limited.limits.payloadTruncated, true);
});

test('管理员日报页面实时读取受限报告并安全打开外链', () => {
  const page = read('src/app/admin/notifications/page.tsx');
  const panel = read('src/components/admin/notifications/DailyDigestPanel.tsx');
  const service = read('src/lib/admin-notifications.ts');

  assert.match(page, /await requireAdmin\(['"]\/admin\/notifications['"]\)/);
  assert.match(page, /buildDailyDigestReport\(\)/);
  assert.match(panel, /target=["']_blank["']/);
  assert.match(panel, /rel=["']noopener noreferrer nofollow["']/);
  assert.match(service, /MAX_DAILY_DIGEST_ITEMS_PER_SECTION\s*=\s*4/);
  assert.match(service, /MAX_DAILY_DIGEST_ITEMS\s*=\s*32/);
  assert.match(service, /MAX_DAILY_DIGEST_METADATA_BYTES\s*=\s*48_000/);
  assert.match(service, /metadata:\s*toInputJsonValue\(\{ dailyDigest: report \}\)/);
  assert.match(service, /IngestionVerificationStatus\.UNVERIFIED/);
  assert.match(service, /IngestionVerificationStatus\.PARTIALLY_VERIFIED/);
  assert.match(service, /IngestionVerificationStatus\.CONFLICTING/);
});
