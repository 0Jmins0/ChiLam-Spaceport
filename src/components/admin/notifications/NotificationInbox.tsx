'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { AdminNotificationSeverity, AdminNotificationType } from '@/generated/prisma/client';
import { cn } from '@/lib/cn';
import {
  formatNotificationDate,
  notificationSeverityLabel,
  notificationTypeLabel,
} from './notification-display';

export interface NotificationListItem {
  id: string;
  type: AdminNotificationType;
  severity: AdminNotificationSeverity;
  title: string;
  message: string;
  actionUrl: string | null;
  readAt: string | null;
  createdAt: string;
  draft: { id: string; originalTitle: string } | null;
  source: { id: string; name: string } | null;
}

export function NotificationInbox({
  items,
  totalCount,
  unreadCount,
  activeType,
}: {
  items: NotificationListItem[];
  totalCount: number;
  unreadCount: number;
  activeType?: AdminNotificationType;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const unreadItems = useMemo(() => items.filter((item) => !item.readAt), [items]);
  const selectedUnreadIds = useMemo(
    () => unreadItems.filter((item) => selected.has(item.id)).map((item) => item.id),
    [selected, unreadItems],
  );

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function submit(url: string, body?: object) {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(url, {
        method: 'PATCH',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '标记已读失败');
      setMessage(`已标记 ${result.data.updatedCount} 条通知`);
      setSelected(new Set());
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '标记已读失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-md border border-border-gold bg-bg-dark/45">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-gold/50 px-4 py-3">
        <div>
          <h3 className="text-sm font-medium text-text-primary">
            共 {totalCount.toLocaleString('zh-CN')} 条通知
          </h3>
          <p className="mt-0.5 text-xs text-text-muted">
            未读 {unreadCount.toLocaleString('zh-CN')} · 当前页已选 {selected.size}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {message && (
            <span className="text-xs text-text-muted" role="status">
              {message}
            </span>
          )}
          <button
            type="button"
            disabled={busy || selectedUnreadIds.length === 0}
            onClick={() => submit('/api/admin/notifications', { ids: selectedUnreadIds })}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent disabled:opacity-40"
          >
            标记所选已读
          </button>
          <button
            type="button"
            disabled={busy || unreadCount === 0}
            onClick={() =>
              submit('/api/admin/notifications', { all: true, type: activeType || null })
            }
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent disabled:opacity-40"
          >
            {activeType ? '此类型全部已读' : '全部标记已读'}
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <p className="px-4 py-16 text-center text-sm text-text-muted">没有符合条件的通知</p>
      ) : (
        <div className="divide-y divide-border-gold/30">
          {items.map((item) => (
            <NotificationRow
              key={item.id}
              item={item}
              checked={selected.has(item.id)}
              busy={busy}
              onToggle={() => toggle(item.id)}
              onRead={() => submit(`/api/admin/notifications/${item.id}`)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function NotificationRow({
  item,
  checked,
  busy,
  onToggle,
  onRead,
}: {
  item: NotificationListItem;
  checked: boolean;
  busy: boolean;
  onToggle: () => void;
  onRead: () => void;
}) {
  const unread = !item.readAt;
  return (
    <article
      className={cn(
        'grid gap-3 px-4 py-4 sm:grid-cols-[24px_minmax(0,1fr)_auto]',
        unread && 'bg-accent/[0.035]',
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        aria-label={`选择通知：${item.title}`}
        className="mt-1 h-4 w-4 accent-[var(--color-accent)]"
      />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          {unread && <span className="h-2 w-2 rounded-full bg-accent" aria-label="未读" />}
          <span className="rounded border border-border-gold/70 px-1.5 py-0.5 text-[10px] text-text-muted">
            {notificationTypeLabel[item.type]}
          </span>
          <span
            className={cn(
              'rounded border px-1.5 py-0.5 text-[10px]',
              item.severity === 'CRITICAL'
                ? 'border-red-400/40 text-red-200'
                : item.severity === 'WARNING'
                  ? 'border-amber-400/40 text-amber-200'
                  : 'border-border-gold/70 text-text-muted',
            )}
          >
            {notificationSeverityLabel[item.severity]}
          </span>
          <h4 className="min-w-0 text-sm font-medium text-text-primary">{item.title}</h4>
        </div>
        <p className="mt-2 text-sm leading-6 text-text-secondary">{item.message}</p>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
          <span>{formatNotificationDate(item.createdAt)}</span>
          {item.source && <span>渠道：{item.source.name}</span>}
          {item.draft && (
            <span className="max-w-full truncate">草稿：{item.draft.originalTitle}</span>
          )}
        </div>
      </div>
      <div className="flex items-start gap-2 sm:justify-end">
        {item.actionUrl && (
          <Link
            href={item.actionUrl}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent"
          >
            查看
          </Link>
        )}
        {unread && (
          <button
            type="button"
            disabled={busy}
            onClick={onRead}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent disabled:opacity-40"
          >
            已读
          </button>
        )}
      </div>
    </article>
  );
}
