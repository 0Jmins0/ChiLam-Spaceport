import {
  AdminNotificationSeverity,
  AdminNotificationType,
  IngestionDraftStatus,
  IngestionRunStatus,
  IngestionVerificationStatus,
  Prisma,
  UserRole,
} from '@/generated/prisma/client';

const MAX_NOTIFICATION_TITLE = 160;
const MAX_NOTIFICATION_MESSAGE = 2_000;
const MAX_DEDUPE_KEY = 240;
const MAX_BULK_IDS = 100;
const MAX_DAILY_DIGEST_ITEMS_PER_SECTION = 4;
const MAX_DAILY_DIGEST_ITEMS = 32;
const MAX_DAILY_DIGEST_METADATA_BYTES = 48_000;
const DAILY_DIGEST_QUERY_TAKE = 16;
const MAX_DIGEST_TITLE = 180;
const MAX_DIGEST_SUMMARY = 360;
const MAX_DIGEST_LABEL = 120;

const pendingDraftStatuses = [
  IngestionDraftStatus.PENDING,
  IngestionDraftStatus.IN_REVIEW,
  IngestionDraftStatus.NEEDS_REVISION,
  IngestionDraftStatus.PUBLISH_FAILED,
];

const digestDraftSelect = {
  id: true,
  originalTitle: true,
  originalUrl: true,
  originalSourceName: true,
  originalPlatform: true,
  originalPublishedAt: true,
  collectedAt: true,
  aiTitle: true,
  aiSummary: true,
  aiTargetType: true,
  aiCategory: true,
  aiTags: true,
  editorTitle: true,
  editorSummary: true,
  editorSourceName: true,
  editorOriginalUrl: true,
  editorPublishedAt: true,
  editorCategory: true,
  editorTags: true,
  targetType: true,
  priority: true,
  status: true,
  duplicateReason: true,
  source: {
    select: {
      name: true,
      platform: true,
      sourceUrl: true,
      feedUrl: true,
      isOfficial: true,
    },
  },
} satisfies Prisma.IngestionDraftSelect;

type DigestDraftRow = Prisma.IngestionDraftGetPayload<{ select: typeof digestDraftSelect }>;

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

export type DailyDigestSectionKey =
  | 'exclusiveInterviews'
  | 'officialAndSocial'
  | 'latestNews'
  | 'industryUpdates'
  | 'mediaAssets'
  | 'unverifiedLeads'
  | 'duplicatesAndBackfill'
  | 'sourceCoverage';

export interface DailyDigestItem {
  id: string;
  kind: 'DRAFT' | 'ASSET' | 'RUN';
  title: string;
  sourceName: string;
  sourceUrl: string;
  originalPublishedAt: string | null;
  collectedAt: string;
  summary: string | null;
  classification: string | null;
  target: string | null;
  reviewStatus: string;
  platform: string | null;
  adminUrl: string;
}

export interface DailyDigestSection {
  key: DailyDigestSectionKey;
  title: string;
  description: string;
  total: number;
  truncated: boolean;
  items: DailyDigestItem[];
}

export interface DailyDigestReport {
  schemaVersion: '1.0';
  dateKey: string;
  generatedAt: string;
  summary: DailyDigestSummary;
  channelCoverage: {
    configuredSources: number;
    enabledSources: number;
    sourcesSucceededToday: number;
    sourcesFailedToday: number;
    latestSuccessAt: string | null;
  };
  sections: DailyDigestSection[];
  limits: {
    maxItemsPerSection: number;
    maxTotalItems: number;
    maxPayloadBytes: number;
    payloadBytes: number;
    payloadTruncated: boolean;
  };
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

function truncateText(value: string | null | undefined, maxLength: number) {
  const normalized = value?.trim();
  if (!normalized) return null;
  return normalized.length <= maxLength
    ? normalized
    : `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function normalizeDailyDigestExternalUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function draftToDigestItem(draft: DigestDraftRow): DailyDigestItem | null {
  const sourceUrl = normalizeDailyDigestExternalUrl(
    draft.editorOriginalUrl ||
      draft.originalUrl ||
      draft.source?.sourceUrl ||
      draft.source?.feedUrl,
  );
  if (!sourceUrl) return null;

  return {
    id: draft.id,
    kind: 'DRAFT',
    title:
      truncateText(draft.editorTitle || draft.aiTitle || draft.originalTitle, MAX_DIGEST_TITLE) ||
      draft.originalTitle,
    sourceName:
      truncateText(
        draft.editorSourceName || draft.originalSourceName || draft.source?.name,
        MAX_DIGEST_LABEL,
      ) || draft.originalSourceName,
    sourceUrl,
    originalPublishedAt:
      (draft.editorPublishedAt || draft.originalPublishedAt)?.toISOString() ?? null,
    collectedAt: draft.collectedAt.toISOString(),
    summary: truncateText(draft.editorSummary || draft.aiSummary, MAX_DIGEST_SUMMARY),
    classification: truncateText(
      draft.editorCategory || draft.aiCategory || draft.editorTags[0] || draft.aiTags[0],
      MAX_DIGEST_LABEL,
    ),
    target: draft.targetType || draft.aiTargetType,
    reviewStatus: draft.status,
    platform: truncateText(draft.source?.platform || draft.originalPlatform, MAX_DIGEST_LABEL),
    adminUrl: `/admin/review/${draft.id}`,
  };
}

function makeDigestSection(
  key: DailyDigestSectionKey,
  title: string,
  description: string,
  total: number,
  candidates: Array<DailyDigestItem | null>,
): DailyDigestSection {
  const items = candidates
    .filter((item): item is DailyDigestItem => item !== null)
    .slice(0, MAX_DAILY_DIGEST_ITEMS_PER_SECTION);
  return { key, title, description, total, truncated: total > items.length, items };
}

function payloadBytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function toInputJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

export function limitDailyDigestReportPayload(report: DailyDigestReport): DailyDigestReport {
  const sectionLimitApplied = report.sections.some(
    (section) => section.items.length > MAX_DAILY_DIGEST_ITEMS_PER_SECTION,
  );
  const limited: DailyDigestReport = {
    ...report,
    sections: report.sections.map((section) => ({
      ...section,
      truncated: section.truncated || section.items.length > MAX_DAILY_DIGEST_ITEMS_PER_SECTION,
      items: section.items.slice(0, MAX_DAILY_DIGEST_ITEMS_PER_SECTION),
    })),
    limits: { ...report.limits, payloadBytes: 0, payloadTruncated: sectionLimitApplied },
  };

  function refreshPayloadBytes() {
    let bytes = payloadBytes(limited);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      limited.limits.payloadBytes = bytes;
      const next = payloadBytes(limited);
      if (next === bytes) return next;
      bytes = next;
    }
    limited.limits.payloadBytes = bytes;
    return payloadBytes(limited);
  }

  let totalItems = limited.sections.reduce((sum, section) => sum + section.items.length, 0);
  for (let index = limited.sections.length - 1; totalItems > MAX_DAILY_DIGEST_ITEMS; index -= 1) {
    if (index < 0) index = limited.sections.length - 1;
    const section = limited.sections[index];
    if (section.items.pop()) {
      section.truncated = true;
      limited.limits.payloadTruncated = true;
      totalItems -= 1;
    }
  }

  let bytes = refreshPayloadBytes();
  for (
    let index = limited.sections.length - 1;
    bytes > MAX_DAILY_DIGEST_METADATA_BYTES;
    index -= 1
  ) {
    if (index < 0) index = limited.sections.length - 1;
    const section = limited.sections[index];
    const removed = section.items.pop();
    if (!removed) {
      if (limited.sections.every((entry) => entry.items.length === 0)) break;
      continue;
    }
    section.truncated = true;
    limited.limits.payloadTruncated = true;
    bytes = refreshPayloadBytes();
  }

  refreshPayloadBytes();
  return limited;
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

async function queryDailyDigestSummary(
  prisma: Awaited<ReturnType<typeof getPrisma>>,
  dateKey: string,
  start: Date,
  end: Date,
): Promise<DailyDigestSummary> {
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
    prisma.ingestionDraft.count({ where: { status: { in: pendingDraftStatuses } } }),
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

export async function buildDailyDigestSummary(now = new Date()): Promise<DailyDigestSummary> {
  const prisma = await getPrisma();
  const { dateKey, start, end } = getHongKongDayWindow(now);
  return queryDailyDigestSummary(prisma, dateKey, start, end);
}

export async function buildDailyDigestReport(now = new Date()): Promise<DailyDigestReport> {
  const prisma = await getPrisma();
  const { dateKey, start, end } = getHongKongDayWindow(now);
  const collectedToday = { gte: start, lt: end };
  const targetInterview = {
    OR: [{ targetType: 'INTERVIEW' as const }, { aiTargetType: 'INTERVIEW' as const }],
  };
  const targetNews = {
    OR: [{ targetType: 'NEWS_ARTICLE' as const }, { aiTargetType: 'NEWS_ARTICLE' as const }],
  };
  const industryKeywords = [
    '影视',
    '电影',
    '电视',
    '剧集',
    '综艺',
    '演出',
    '演唱会',
    '舞台',
    '音乐剧',
    '品牌',
    '代言',
    '活动',
    '直播',
    'production',
    'movie',
    'film',
    'drama',
    'variety',
    'performance',
    'concert',
    'stage',
    'musical',
    'brand',
    'endorsement',
    'campaign',
    'livestream',
  ];
  const industryCategoryFilters: Prisma.IngestionDraftWhereInput[] = industryKeywords.flatMap(
    (keyword) => [
      { editorCategory: { contains: keyword, mode: 'insensitive' as const } },
      { aiCategory: { contains: keyword, mode: 'insensitive' as const } },
    ],
  );
  industryCategoryFilters.push(
    { editorTags: { hasSome: industryKeywords } },
    { aiTags: { hasSome: industryKeywords } },
  );

  const exclusiveWhere = {
    collectedAt: collectedToday,
    aiIsExclusive: true,
    ...targetInterview,
  } satisfies Prisma.IngestionDraftWhereInput;
  const officialAndSocialWhere = {
    collectedAt: collectedToday,
    OR: [
      { source: { isOfficial: true } },
      { targetType: 'SOCIAL_POST' as const },
      { aiTargetType: 'SOCIAL_POST' as const },
    ],
  } satisfies Prisma.IngestionDraftWhereInput;
  const latestNewsWhere = {
    collectedAt: collectedToday,
    ...targetNews,
  } satisfies Prisma.IngestionDraftWhereInput;
  const industryWhere = {
    collectedAt: collectedToday,
    OR: industryCategoryFilters,
  } satisfies Prisma.IngestionDraftWhereInput;
  const unverifiedWhere = {
    collectedAt: collectedToday,
    verificationStatus: {
      in: [
        IngestionVerificationStatus.UNVERIFIED,
        IngestionVerificationStatus.PARTIALLY_VERIFIED,
        IngestionVerificationStatus.CONFLICTING,
      ],
    },
  } satisfies Prisma.IngestionDraftWhereInput;
  const duplicateAndBackfillWhere = {
    collectedAt: collectedToday,
    OR: [{ duplicateOfId: { not: null } }, { originalPublishedAt: { lt: start } }],
  } satisfies Prisma.IngestionDraftWhereInput;
  const assetWhere = {
    createdAt: collectedToday,
    type: { in: ['IMAGE' as const, 'VIDEO' as const, 'EMBED' as const] },
  } satisfies Prisma.IngestionAssetWhereInput;
  const sourceFailureWhere = {
    startedAt: collectedToday,
    status: { in: [IngestionRunStatus.FAILED, IngestionRunStatus.ACCESS_RESTRICTED] },
  } satisfies Prisma.IngestionRunWhereInput;

  const [
    summary,
    exclusiveTotal,
    exclusiveDrafts,
    officialAndSocialTotal,
    officialAndSocialDrafts,
    latestNewsTotal,
    latestNewsDrafts,
    industryTotal,
    industryDrafts,
    assetTotal,
    assets,
    unverifiedTotal,
    unverifiedDrafts,
    duplicateAndBackfillTotal,
    duplicateAndBackfillDrafts,
    sourceFailureTotal,
    sourceFailureRuns,
    configuredSources,
    enabledSources,
    sourcesSucceededToday,
    sourcesFailedToday,
    latestSuccess,
  ] = await Promise.all([
    queryDailyDigestSummary(prisma, dateKey, start, end),
    prisma.ingestionDraft.count({ where: exclusiveWhere }),
    prisma.ingestionDraft.findMany({
      where: exclusiveWhere,
      orderBy: [{ priority: 'asc' }, { collectedAt: 'desc' }],
      take: DAILY_DIGEST_QUERY_TAKE,
      select: digestDraftSelect,
    }),
    prisma.ingestionDraft.count({ where: officialAndSocialWhere }),
    prisma.ingestionDraft.findMany({
      where: officialAndSocialWhere,
      orderBy: { collectedAt: 'desc' },
      take: DAILY_DIGEST_QUERY_TAKE,
      select: digestDraftSelect,
    }),
    prisma.ingestionDraft.count({ where: latestNewsWhere }),
    prisma.ingestionDraft.findMany({
      where: latestNewsWhere,
      orderBy: [{ originalPublishedAt: 'desc' }, { collectedAt: 'desc' }],
      take: DAILY_DIGEST_QUERY_TAKE,
      select: digestDraftSelect,
    }),
    prisma.ingestionDraft.count({ where: industryWhere }),
    prisma.ingestionDraft.findMany({
      where: industryWhere,
      orderBy: { collectedAt: 'desc' },
      take: DAILY_DIGEST_QUERY_TAKE,
      select: digestDraftSelect,
    }),
    prisma.ingestionAsset.count({ where: assetWhere }),
    prisma.ingestionAsset.findMany({
      where: assetWhere,
      orderBy: { createdAt: 'desc' },
      take: DAILY_DIGEST_QUERY_TAKE,
      select: {
        id: true,
        type: true,
        originalUrl: true,
        sourceName: true,
        caption: true,
        aiCategory: true,
        aiNotes: true,
        authorization: true,
        status: true,
        draft: { select: digestDraftSelect },
      },
    }),
    prisma.ingestionDraft.count({ where: unverifiedWhere }),
    prisma.ingestionDraft.findMany({
      where: unverifiedWhere,
      orderBy: [{ priority: 'asc' }, { collectedAt: 'desc' }],
      take: DAILY_DIGEST_QUERY_TAKE,
      select: digestDraftSelect,
    }),
    prisma.ingestionDraft.count({ where: duplicateAndBackfillWhere }),
    prisma.ingestionDraft.findMany({
      where: duplicateAndBackfillWhere,
      orderBy: { collectedAt: 'desc' },
      take: DAILY_DIGEST_QUERY_TAKE,
      select: digestDraftSelect,
    }),
    prisma.ingestionRun.count({ where: sourceFailureWhere }),
    prisma.ingestionRun.findMany({
      where: sourceFailureWhere,
      orderBy: { startedAt: 'desc' },
      take: DAILY_DIGEST_QUERY_TAKE,
      select: {
        id: true,
        status: true,
        startedAt: true,
        errorCode: true,
        errorMessage: true,
        fetchedCount: true,
        createdCount: true,
        duplicateCount: true,
        failedCount: true,
        source: {
          select: {
            name: true,
            platform: true,
            method: true,
            sourceUrl: true,
            feedUrl: true,
          },
        },
      },
    }),
    prisma.ingestionSource.count(),
    prisma.ingestionSource.count({ where: { isEnabled: true } }),
    prisma.ingestionSource.count({ where: { lastSuccessAt: collectedToday } }),
    prisma.ingestionSource.count({ where: { lastFailureAt: collectedToday } }),
    prisma.ingestionSource.findFirst({
      where: { lastSuccessAt: { not: null } },
      orderBy: { lastSuccessAt: 'desc' },
      select: { lastSuccessAt: true },
    }),
  ]);

  const sections: DailyDigestSection[] = [
    makeDigestSection(
      'exclusiveInterviews',
      '独家专访',
      'AI 标记为独家且建议目标为 Interview 的当日草稿。',
      exclusiveTotal,
      exclusiveDrafts.map(draftToDigestItem),
    ),
    makeDigestSection(
      'officialAndSocial',
      '官方及社交动态',
      '来自已标记官方渠道或建议目标为 SocialPost 的当日草稿。',
      officialAndSocialTotal,
      officialAndSocialDrafts.map(draftToDigestItem),
    ),
    makeDigestSection(
      'latestNews',
      '最新新闻',
      '建议目标为 NewsArticle 的当日采集内容。',
      latestNewsTotal,
      latestNewsDrafts.map(draftToDigestItem),
    ),
    makeDigestSection(
      'industryUpdates',
      '影视、演出及品牌相关',
      '根据人工或 AI 分类字段匹配影视、演出、品牌和直播主题。',
      industryTotal,
      industryDrafts.map(draftToDigestItem),
    ),
    makeDigestSection(
      'mediaAssets',
      '图片及视频物料',
      '当日进入候选素材表的图片、视频和合法嵌入资源。',
      assetTotal,
      assets.map((asset): DailyDigestItem | null => {
        const sourceUrl = normalizeDailyDigestExternalUrl(asset.originalUrl);
        if (!sourceUrl) return null;
        const draft = asset.draft;
        return {
          id: asset.id,
          kind: 'ASSET',
          title:
            truncateText(
              asset.caption || draft.editorTitle || draft.aiTitle || draft.originalTitle,
              MAX_DIGEST_TITLE,
            ) || draft.originalTitle,
          sourceName:
            truncateText(
              asset.sourceName || draft.editorSourceName || draft.originalSourceName,
              MAX_DIGEST_LABEL,
            ) || draft.originalSourceName,
          sourceUrl,
          originalPublishedAt:
            (draft.editorPublishedAt || draft.originalPublishedAt)?.toISOString() ?? null,
          collectedAt: draft.collectedAt.toISOString(),
          summary: truncateText(
            asset.aiNotes || draft.editorSummary || draft.aiSummary,
            MAX_DIGEST_SUMMARY,
          ),
          classification: truncateText(asset.aiCategory || asset.type, MAX_DIGEST_LABEL),
          target: draft.targetType || draft.aiTargetType,
          reviewStatus: `${asset.status} · ${asset.authorization}`,
          platform: truncateText(
            draft.source?.platform || draft.originalPlatform,
            MAX_DIGEST_LABEL,
          ),
          adminUrl: `/admin/review/${draft.id}`,
        };
      }),
    ),
    makeDigestSection(
      'unverifiedLeads',
      '待核实线索',
      '核实状态为未核实、部分核实或存在冲突的当日草稿。',
      unverifiedTotal,
      unverifiedDrafts.map(draftToDigestItem),
    ),
    makeDigestSection(
      'duplicatesAndBackfill',
      '重复及补录',
      '已关联重复项，或原始发布时间早于今日但今日补采的草稿。',
      duplicateAndBackfillTotal,
      duplicateAndBackfillDrafts.map((draft) => {
        const item = draftToDigestItem(draft);
        if (!item) return null;
        return {
          ...item,
          summary: truncateText(draft.duplicateReason || item.summary, MAX_DIGEST_SUMMARY),
        };
      }),
    ),
    makeDigestSection(
      'sourceCoverage',
      '渠道覆盖及失败',
      '当日失败或访问受限的采集运行；覆盖情况见本报告顶部统计。',
      sourceFailureTotal,
      sourceFailureRuns.map((run): DailyDigestItem | null => {
        const sourceUrl = normalizeDailyDigestExternalUrl(
          run.source?.sourceUrl || run.source?.feedUrl,
        );
        if (!sourceUrl || !run.source) return null;
        return {
          id: run.id,
          kind: 'RUN',
          title: truncateText(run.source.name, MAX_DIGEST_TITLE) || run.source.name,
          sourceName: truncateText(run.source.name, MAX_DIGEST_LABEL) || run.source.name,
          sourceUrl,
          originalPublishedAt: null,
          collectedAt: run.startedAt.toISOString(),
          summary: truncateText(
            run.errorMessage ||
              [
                run.errorCode,
                `抓取 ${run.fetchedCount}`,
                `新建 ${run.createdCount}`,
                `重复 ${run.duplicateCount}`,
                `失败 ${run.failedCount}`,
              ]
                .filter(Boolean)
                .join('；'),
            MAX_DIGEST_SUMMARY,
          ),
          classification: truncateText(run.source.platform, MAX_DIGEST_LABEL),
          target: run.source.method,
          reviewStatus: run.status,
          platform: truncateText(run.source.platform, MAX_DIGEST_LABEL),
          adminUrl: '/admin/operations',
        };
      }),
    ),
  ];

  return limitDailyDigestReportPayload({
    schemaVersion: '1.0',
    dateKey,
    generatedAt: now.toISOString(),
    summary,
    channelCoverage: {
      configuredSources,
      enabledSources,
      sourcesSucceededToday,
      sourcesFailedToday,
      latestSuccessAt: latestSuccess?.lastSuccessAt?.toISOString() ?? null,
    },
    sections,
    limits: {
      maxItemsPerSection: MAX_DAILY_DIGEST_ITEMS_PER_SECTION,
      maxTotalItems: MAX_DAILY_DIGEST_ITEMS,
      maxPayloadBytes: MAX_DAILY_DIGEST_METADATA_BYTES,
      payloadBytes: 0,
      payloadTruncated: false,
    },
  });
}

export async function generateDailyDigestNotification(now = new Date()) {
  const report = await buildDailyDigestReport(now);
  const { summary } = report;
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
    actionUrl: '/admin/notifications',
    metadata: toInputJsonValue({ dailyDigest: report }),
  });
  return { report, summary, ...notification };
}
