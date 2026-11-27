import type {
  IngestionDraftStatus,
  IngestionPriority,
  IngestionTargetType,
} from '@/generated/prisma/client';

export const draftStatusLabel: Record<IngestionDraftStatus, string> = {
  PENDING: '待审核',
  IN_REVIEW: '审核中',
  APPROVED: '已批准',
  PUBLISHING: '发布中',
  PUBLISHED: '已发布',
  REJECTED: '已拒绝',
  NEEDS_REVISION: '需修订',
  PUBLISH_FAILED: '发布失败',
};

export const targetTypeLabel: Record<IngestionTargetType | string, string> = {
  NEWS_ARTICLE: '新闻报道',
  SOCIAL_POST: '社交动态',
  INTERVIEW: '访谈',
};

export const priorityLabel: Record<IngestionPriority, string> = {
  S: 'S · 独家/重大',
  A: 'A · 官方/重要',
  B: 'B · 有价值补充',
  C: 'C · 待核实线索',
};

const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Hong_Kong',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatHongKongDate(value: Date | string | null | undefined) {
  return value ? dateFormatter.format(new Date(value)) : '未记录';
}

export function jsonText(value: unknown) {
  if (value === null || value === undefined) return '';
  return JSON.stringify(value, null, 2);
}
