import { prisma } from '@/lib/db';
import { GuestbookTab, ModerationStatus } from '@/generated/prisma/client';
import type {
  PaginatedResponse,
  GuestbookItem,
  GuestbookDetail,
  CommentItem,
  MessageTab,
  ImageCropData,
} from '@/lib/types';

const PAGE_SIZE = 12;

// Tab 映射：前端 lowercase → Prisma enum
const tabMap: Record<MessageTab, GuestbookTab> = {
  message: GuestbookTab.MESSAGE,
  story: GuestbookTab.STORY,
  feedback: GuestbookTab.FEEDBACK,
};

// 反向映射
const reverseTabMap: Record<GuestbookTab, MessageTab> = {
  [GuestbookTab.MESSAGE]: 'message',
  [GuestbookTab.STORY]: 'story',
  [GuestbookTab.FEEDBACK]: 'feedback',
};

// 留言列表
export async function getGuestbookEntries(options?: {
  tab?: MessageTab;
  page?: number;
  pageSize?: number;
  storyTag?: string;
}): Promise<PaginatedResponse<GuestbookItem>> {
  const page = options?.page ?? 1;
  const pageSize = options?.pageSize ?? PAGE_SIZE;

  const where: Record<string, unknown> = {
    status: ModerationStatus.APPROVED,
    ...(options?.tab && tabMap[options.tab] ? { tab: tabMap[options.tab] } : {}),
    ...(options?.storyTag ? { storyTags: { has: options.storyTag } } : {}),
  };

  const [rawItems, totalCount] = await Promise.all([
    prisma.guestbook.findMany({
      where,
      include: { images: { select: { url: true }, take: 1 } },
      orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.guestbook.count({ where }),
  ]);

  // 批量获取评论数
  const ids = rawItems.map((item) => item.id);
  const commentCounts = await prisma.comment.groupBy({
    by: ['targetId'],
    where: { targetType: 'guestbook', targetId: { in: ids } },
    _count: { id: true },
  });
  const countMap = new Map(commentCounts.map((c) => [c.targetId, c._count.id]));

  const totalPages = Math.ceil(totalCount / pageSize);

  const items: GuestbookItem[] = rawItems.map((item) => ({
    id: item.id,
    tab: reverseTabMap[item.tab],
    nickname: item.nickname,
    content: item.content,
    storyTags: item.storyTags,
    relatedYear: item.relatedYear,
    likesCount: item.likesCount,
    commentsCount: countMap.get(item.id) ?? 0,
    createdAt: item.createdAt.toISOString(),
    userId: item.userId,
    isFeatured: item.isFeatured,
    thumbnail: item.images?.[0]?.url ?? null,
    imageCropData: (item.imageCropData as ImageCropData | null) ?? null,
    imageAsBackground: item.imageAsBackground,
  }));

  return { items, totalCount, currentPage: page, totalPages, hasMore: page < totalPages };
}

// 留言详情
export async function getGuestbookById(id: string): Promise<GuestbookDetail | null> {
  const raw = await prisma.guestbook.findFirst({
    where: { id, status: ModerationStatus.APPROVED },
    include: { images: { select: { url: true, alt: true } } },
  });

  if (!raw) return null;

  const commentsCount = await prisma.comment.count({
    where: { targetType: 'guestbook', targetId: id },
  });

  return {
    id: raw.id,
    tab: reverseTabMap[raw.tab],
    nickname: raw.nickname,
    content: raw.content,
    storyTags: raw.storyTags,
    relatedYear: raw.relatedYear,
    likesCount: raw.likesCount,
    commentsCount,
    createdAt: raw.createdAt.toISOString(),
    userId: raw.userId,
    isFeatured: raw.isFeatured,
    thumbnail: raw.images?.[0]?.url ?? null,
    imageCropData: (raw.imageCropData as ImageCropData | null) ?? null,
    imageAsBackground: raw.imageAsBackground,
    images: raw.images,
  };
}

// 各 tab 数量统计
export async function getGuestbookCounts(): Promise<Record<MessageTab, number>> {
  const [message, story, feedback] = await Promise.all([
    prisma.guestbook.count({ where: { status: ModerationStatus.APPROVED, tab: 'MESSAGE' } }),
    prisma.guestbook.count({ where: { status: ModerationStatus.APPROVED, tab: 'STORY' } }),
    prisma.guestbook.count({ where: { status: ModerationStatus.APPROVED, tab: 'FEEDBACK' } }),
  ]);
  return { message, story, feedback };
}

// 评论列表
export async function getCommentsByTarget(
  targetType: string,
  targetId: string,
  page?: number,
): Promise<PaginatedResponse<CommentItem>> {
  const pageNum = page ?? 1;
  const pageSize = 20;

  if (targetType === 'guestbook') {
    const publicTarget = await prisma.guestbook.findFirst({
      where: { id: targetId, status: ModerationStatus.APPROVED },
      select: { id: true },
    });
    if (!publicTarget) {
      return {
        items: [],
        totalCount: 0,
        currentPage: pageNum,
        totalPages: 0,
        hasMore: false,
      };
    }
  }

  const where = { targetType, targetId };

  const [rawItems, totalCount] = await Promise.all([
    prisma.comment.findMany({
      where,
      include: { image: { select: { url: true, alt: true } } },
      orderBy: { createdAt: 'asc' },
      skip: (pageNum - 1) * pageSize,
      take: pageSize,
    }),
    prisma.comment.count({ where }),
  ]);

  const totalPages = Math.ceil(totalCount / pageSize);

  const items: CommentItem[] = rawItems.map((item) => ({
    id: item.id,
    nickname: item.nickname,
    content: item.content,
    createdAt: item.createdAt.toISOString(),
    userId: item.userId,
    image: item.image ? { url: item.image.url, alt: item.image.alt } : null,
  }));

  return { items, totalCount, currentPage: pageNum, totalPages, hasMore: pageNum < totalPages };
}

// 精选留言数量
export async function getFeaturedCount(): Promise<number> {
  return prisma.guestbook.count({
    where: { status: ModerationStatus.APPROVED, isFeatured: true },
  });
}
