import Link from 'next/link';
import { AdminNotificationType } from '@/generated/prisma/client';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { DailyDigestPanel } from '@/components/admin/notifications/DailyDigestPanel';
import { DigestButton } from '@/components/admin/notifications/DigestButton';
import { NotificationFilters } from '@/components/admin/notifications/NotificationFilters';
import { NotificationInbox } from '@/components/admin/notifications/NotificationInbox';
import {
  buildDailyDigestReport,
  listAdminNotifications,
  type NotificationReadFilter,
} from '@/lib/admin-notifications';
import { requireAdmin } from '../require-admin';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

function parseType(value?: string) {
  return value && Object.values(AdminNotificationType).includes(value as AdminNotificationType)
    ? (value as AdminNotificationType)
    : undefined;
}

function parseRead(value?: string): NotificationReadFilter {
  return value === 'read' || value === 'unread' ? value : 'all';
}

function pageHref(
  type: AdminNotificationType | undefined,
  read: NotificationReadFilter,
  page: number,
) {
  const params = new URLSearchParams();
  if (type) params.set('type', type);
  if (read !== 'all') params.set('read', read);
  params.set('page', String(page));
  return `/admin/notifications?${params.toString()}`;
}

export default async function AdminNotificationsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const admin = await requireAdmin('/admin/notifications');
  const raw = await searchParams;
  const type = parseType(first(raw.type));
  const read = parseRead(first(raw.read));
  const rawPage = Number(first(raw.page));
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const [data, digest] = await Promise.all([
    listAdminNotifications(admin.adminId, { type, read, page, pageSize: 25 }),
    buildDailyDigestReport(),
  ]);

  return (
    <>
      <AdminPageHeader
        eyebrow="ADMIN ALERTS"
        title="管理员通知"
        description="集中查看独家候选、审核积压、渠道异常、发布失败和管理员手动生成的真实数据日报。"
        actions={<DigestButton />}
      />
      <DailyDigestPanel report={digest} />
      <NotificationFilters type={type} read={read} />
      <NotificationInbox
        items={data.items.map((item) => ({
          ...item,
          readAt: item.readAt?.toISOString() ?? null,
          createdAt: item.createdAt.toISOString(),
        }))}
        totalCount={data.pagination.totalCount}
        unreadCount={data.unreadCount}
        activeType={type}
      />
      {data.pagination.totalPages > 1 && (
        <nav
          className="mt-4 flex items-center justify-between text-sm text-text-muted"
          aria-label="通知分页"
        >
          <span>
            第 {data.pagination.page} / {data.pagination.totalPages} 页
          </span>
          <div className="flex gap-2">
            {data.pagination.page > 1 && (
              <Link
                href={pageHref(type, read, data.pagination.page - 1)}
                className="rounded-md border border-border-gold px-3 py-2 hover:border-accent hover:text-accent"
              >
                上一页
              </Link>
            )}
            {data.pagination.hasMore && (
              <Link
                href={pageHref(type, read, data.pagination.page + 1)}
                className="rounded-md border border-border-gold px-3 py-2 hover:border-accent hover:text-accent"
              >
                下一页
              </Link>
            )}
          </div>
        </nav>
      )}
    </>
  );
}
