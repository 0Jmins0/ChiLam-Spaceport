import { AdminNotificationType } from '@/generated/prisma/client';
import { notificationTypeLabel } from './notification-display';

const selectClass =
  'h-9 min-w-0 rounded-md border border-border-gold bg-bg-darker px-3 text-sm text-text-secondary outline-none focus:border-accent';

export function NotificationFilters({ type, read }: { type?: string; read?: string }) {
  return (
    <form className="mb-4 grid gap-2 rounded-md border border-border-gold bg-bg-dark/45 p-3 sm:grid-cols-[minmax(0,260px)_minmax(0,180px)_auto]">
      <select name="type" defaultValue={type || ''} className={selectClass}>
        <option value="">全部类型</option>
        {Object.values(AdminNotificationType).map((value) => (
          <option key={value} value={value}>
            {notificationTypeLabel[value]}
          </option>
        ))}
      </select>
      <select name="read" defaultValue={read || 'all'} className={selectClass}>
        <option value="all">全部状态</option>
        <option value="unread">仅未读</option>
        <option value="read">仅已读</option>
      </select>
      <button
        type="submit"
        className="h-9 rounded-md bg-accent px-4 text-sm font-medium text-bg-darker hover:bg-accent-hover sm:justify-self-start"
      >
        筛选
      </button>
    </form>
  );
}
