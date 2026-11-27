import {
  AdminNotificationSeverity,
  AdminNotificationType,
  IngestionDraftStatus,
  IngestionRunStatus,
  Prisma,
  UserRole,
} from '@/generated/prisma/client';

const MAX_NOTIFICATION_TITLE = 160;
const MAX_NOTIFICATION_MESSAGE = 2_000;
const MAX_DEDUPE_KEY = 240;
const MAX_BULK_IDS = 100;

export type NotificationReadFilter = 'all' | 'read' | 'unread';

export interface NotifyActiveAdminsInput {
  type: AdminNotificationType;
  severity?: AdminNotificationSeverity;
  title: string;
  message: string;
  dedupeKey: string;
  draftId?: string | null;
  assetId?: string | null;
  sourceId?: string | null;
  publicationId?: string | null;
  actionUrl?: string | null;
  metadata?: Prisma.InputJsonValue;
}

export interface AdminNotificationFilters {
  type?: AdminNotificationType;
  read?: NotificationReadFilter;
  page?: number;
  pageSize?: number;
}

export interface DailyDigestSummary {
  dateKey: string;
  addedToday: number;
  pendingReview: number;
  exclusiveDrafts: number;
  candidateAssets: number;
  publishedToday: number;
  publishFailures: number;
  sourceFailures: number;
}

function requireText(value: string, name: string, maxLength: number) {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${name} 不能为空`);
  if (normalized.length > maxLength) throw new Error(`${name} 超过 ${maxLength} 个字符`);
  return normalized;
}

function normalizeActionUrl(value?: string | null) {
  if (!value) return null;
  const normalized = value.trim();
  if (!normalized.startsWith('/') || normalized.startsWith('//')) {
    throw new Error('actionUrl 必须是站内相对路径');
  }
  return normalized.slice(0, 500);
}

export function normalizeNotificationInput(input: NotifyActiveAdminsInput) {
  return {
    ...input,
    severity: input.severity ?? AdminNotificationSeverity.INFO,
    title: requireText(input.title, 'title', MAX_NOTIFICATION_TITLE),
    message: requireText(input.message, 'message', MAX_NOTIFICATION_MESSAGE),
    dedupeKey: requireText(input.dedupeKey, 'dedupeKey', MAX_DEDUPE_KEY),
    actionUrl: normalizeActionUrl(input.actionUrl),
  };
}

async function getPrisma() {
  const { prisma } = await import('@/lib/db');
  return prisma;
}

export async function notifyActiveAdmins(input: NotifyActiveAdminsInput) {
  const normalized = normalizeNotificationInput(input);
  const prisma = await getPrisma();
  const recipients = await prisma.user.findMany({
    where: { role: UserRole.ADMIN, isActive: true },
    select: { id: true },
  });

  if (recipients.length === 0) return { recipientCount: 0, createdCount: 0 };

  const result = await prisma.adminNotification.createMany({
    data: recipients.map((recipient) => ({
      recipientId: recipient.id,
      type: normalized.type,
      severity: normalized.severity,
      title: normalized.title,
      message: normalized.message,
      dedupeKey: normalized.dedupeKey,
      draftId: normalized.draftId ?? null,
      assetId: normalized.assetId ?? null,
      sourceId: normalized.sourceId ?? null,
      publicationId: normalized.publicationId ?? null,
      actionUrl: normalized.actionUrl,
      metadata: normalized.metadata,
    })),
    skipDuplicates: true,
  });

  return { recipientCount: recipients.length, createdCount: result.count };
}

function notificationWhere(recipientId: string, filters: AdminNotificationFilters) {
  const read = filters.read ?? 'all';
  return {
    recipientId,
    ...(filters.type ? { type: filters.type } : {}),
    ...(read === 'read' ? { readAt: { not: null } } : {}),
    ...(read === 'unread' ? { readAt: null } : {}),
  } satisfies Prisma.AdminNotificationWhereInput;
}

export async function listAdminNotifications(
  recipientId: string,
  filters: AdminNotificationFilters = {},
) {
  const prisma = await getPrisma();
  const rawPage = filters.page ?? 1;
  const rawPageSize = filters.pageSize ?? 25;
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const pageSize =
    Number.isSafeInteger(rawPageSize) && rawPageSize > 0 ? Math.min(50, rawPageSize) : 25;
  const where = notificationWhere(recipientId, filters);

  const [items, totalCount, unreadCount] = await Promise.all([
    prisma.adminNotification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        type: true,
        severity: true,
        title: true,
        message: true,
        actionUrl: true,
        readAt: true,
        createdAt: true,
        draft: { select: { id: true, originalTitle: true } },
        source: { select: { id: true, name: true } },
      },
    }),
    prisma.adminNotification.count({ where }),
    prisma.adminNotification.count({ where: { recipientId, readAt: null } }),
  ]);

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  return {
    items,
    unreadCount,
    pagination: { page, pageSize, totalCount, totalPages, hasMore: page < totalPages },
  };
}

export async function getAdminUnreadNotificationCount(recipientId: string) {
  const prisma = await getPrisma();
  return prisma.adminNotification.count({ where: { recipientId, readAt: null } });
}

export async function markAdminNotificationRead(recipientId: string, notificationId: string) {
  const prisma = await getPrisma();
  const result = await prisma.adminNotification.updateMany({
    where: { id: notificationId, recipientId, readAt: null },
    data: { readAt: new Date() },
  });
  return { updatedCount: result.count };
}

export async function markAdminNotificationsRead(recipientId: string, notificationIds: string[]) {
  const ids = [...new Set(notificationIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) throw new Error('至少选择一条通知');
  if (ids.length > MAX_BULK_IDS) throw new Error(`单次最多处理 ${MAX_BULK_IDS} 条通知`);

  const prisma = await getPrisma();
  const result = await prisma.adminNotification.updateMany({
    where: { id: { in: ids }, recipientId, readAt: null },
    data: { readAt: new Date() },
  });
  return { updatedCount: result.count };
}

export async function markAllAdminNotificationsRead(
  recipientId: string,
  type?: AdminNotificationType,
) {
  const prisma = await getPrisma();
  const result = await prisma.adminNotification.updateMany({
    where: { recipientId, readAt: null, ...(type ? { type } : {}) },
    data: { readAt: new Date() },
  });
  return { updatedCount: result.count };
}

export function getHongKongDayWindow(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const dateKey = `${values.year}-${values.month}-${values.day}`;
  const start = new Date(`${dateKey}T00:00:00+08:00`);
  return { dateKey, start, end: new Date(start.getTime() + 24 * 60 * 60 * 1_000) };
}

export async function buildDailyDigestSummary(now = new Date()): Promise<DailyDigestSummary> {
  const prisma = await getPrisma();
  const { dateKey, start, end } = getHongKongDayWindow(now);
  const pendingStatuses = [
    IngestionDraftStatus.PENDING,
    IngestionDraftStatus.IN_REVIEW,
    IngestionDraftStatus.NEEDS_REVISION,
    IngestionDraftStatus.PUBLISH_FAILED,
  ];

  const [
    addedToday,
    pendingReview,
    exclusiveDrafts,
    candidateAssets,
    publishedToday,
    publishFailures,
    sourceFailures,
  ] = await Promise.all([
    prisma.ingestionDraft.count({ where: { collectedAt: { gte: start, lt: end } } }),
    prisma.ingestionDraft.count({ where: { status: { in: pendingStatuses } } }),
    prisma.ingestionDraft.count({
      where: { aiIsExclusive: true, collectedAt: { gte: start, lt: end } },
    }),
    prisma.ingestionAsset.count({ where: { status: 'PENDING' } }),
    prisma.ingestionDraft.count({ where: { publishedAt: { gte: start, lt: end } } }),
    prisma.ingestionDraft.count({ where: { status: IngestionDraftStatus.PUBLISH_FAILED } }),
    prisma.ingestionRun.count({
      where: {
        startedAt: { gte: start, lt: end },
        status: { in: [IngestionRunStatus.FAILED, IngestionRunStatus.ACCESS_RESTRICTED] },
      },
    }),
  ]);

  return {
    dateKey,
    addedToday,
    pendingReview,
    exclusiveDrafts,
    candidateAssets,
    publishedToday,
    publishFailures,
    sourceFailures,
  };
}

export async function generateDailyDigestNotification(now = new Date()) {
  const summary = await buildDailyDigestSummary(now);
  const failureCount = summary.publishFailures + summary.sourceFailures;
  const notification = await notifyActiveAdmins({
    type: AdminNotificationType.DAILY_DIGEST,
    severity: failureCount > 0 ? AdminNotificationSeverity.WARNING : AdminNotificationSeverity.INFO,
    title: `${summary.dateKey} 资讯采编日报`,
    message: [
      `今日新增 ${summary.addedToday} 条`,
      `待审核 ${summary.pendingReview} 条`,
      `独家候选 ${summary.exclusiveDrafts} 条`,
      `候选素材 ${summary.candidateAssets} 项`,
      `今日发布 ${summary.publishedToday} 条`,
      `发布失败 ${summary.publishFailures} 条`,
      `渠道失败或受限 ${summary.sourceFailures} 次`,
    ].join('；'),
    dedupeKey: `daily-digest:${summary.dateKey}`,
    actionUrl: '/admin/review',
    metadata: { ...summary },
  });
  return { summary, ...notification };
}
