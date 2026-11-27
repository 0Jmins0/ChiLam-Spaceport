import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AdminNotificationType } from '../../src/generated/prisma/client';
import {
  getHongKongDayWindow,
  normalizeNotificationInput,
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
