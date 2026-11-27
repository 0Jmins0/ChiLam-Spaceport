import type { AdminNotificationSeverity, AdminNotificationType } from '@/generated/prisma/client';

export const notificationTypeLabel: Record<AdminNotificationType, string> = {
  EXCLUSIVE_DRAFT: '独家候选',
  OFFICIAL_DRAFT: '官方资讯',
  REVIEW_BACKLOG: '审核积压',
  SOURCE_FAILURE: '渠道失败',
  PUBLISH_FAILURE: '发布失败',
  DAILY_DIGEST: '每日汇总',
};

export const notificationSeverityLabel: Record<AdminNotificationSeverity, string> = {
  INFO: '信息',
  WARNING: '警告',
  CRITICAL: '紧急',
};

export function formatNotificationDate(value: string) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}
