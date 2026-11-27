'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type {
  IngestionDraftStatus,
  IngestionPriority,
  IngestionTargetType,
} from '@/generated/prisma/client';
import { draftStatusLabel, formatHongKongDate, targetTypeLabel } from './ingestion-display';

interface InboxItem {
  id: string;
  originalTitle: string;
  aiTitle: string | null;
  editorTitle: string | null;
  originalSourceName: string;
  originalUrl: string | null;
  originalPublishedAt: string | null;
  collectedAt: string;
  targetType: IngestionTargetType | null;
  aiTargetType: IngestionTargetType | null;
  priority: IngestionPriority;
  status: IngestionDraftStatus;
  aiSummary: string | null;
  aiIsExclusive: boolean | null;
  duplicateOfId: string | null;
  duplicateScore: number | null;
  version: number;
  source: { id: string; name: string; platform: string } | null;
  thumbnailUrl: string | null;
  _count: { assets: number };
}

export function InboxList({
  items,
  totalCount,
  view,
}: {
  items: InboxItem[];
  totalCount: number;
  view: 'list' | 'cards';
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const selectedItems = useMemo(
    () => items.filter((item) => selected.has(item.id)),
    [items, selected],
  );

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected((current) =>
      current.size === items.length ? new Set() : new Set(items.map((item) => item.id)),
    );
  }

  async function bulkAction(action: 'start_review' | 'defer' | 'reject') {
    if (selectedItems.length === 0) return;
    const reason =
      action === 'reject'
        ? window.prompt('\u8bf7\u8f93\u5165\u62d2\u7edd\u539f\u56e0')?.trim()
        : undefined;
    if (action === 'reject' && !reason) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/admin/ingestion/drafts/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          reason,
          items: selectedItems.map((item) => ({ id: item.id, version: item.version })),
        }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          result.error?.message || result.error || '\u6279\u91cf\u64cd\u4f5c\u5931\u8d25',
        );
      setMessage(
        `\u6210\u529f ${result.data.succeeded} \u6761\uff0c\u5931\u8d25 ${result.data.failed} \u6761`,
      );
      setSelected(new Set());
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '\u6279\u91cf\u64cd\u4f5c\u5931\u8d25');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="rounded-md border border-border-gold bg-bg-dark/45">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-gold/50 px-4 py-3">
        <div>
          <h3 className="text-sm font-medium text-text-primary">
            {'\u5171'} {totalCount.toLocaleString('zh-CN')} {'\u6761\u8349\u7a3f'}
          </h3>
          <p className="mt-0.5 text-xs text-text-muted">
            {'\u5f53\u524d\u9875\u5df2\u9009\u62e9'} {selected.size} {'\u6761'}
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
            disabled={busy || items.length === 0}
            onClick={toggleAll}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent disabled:opacity-40"
          >
            {selected.size === items.length && items.length > 0
              ? '\u53d6\u6d88\u5168\u9009'
              : '\u5168\u9009\u5f53\u524d\u9875'}
          </button>
          <button
            type="button"
            disabled={busy || !selected.size}
            onClick={() => bulkAction('start_review')}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent disabled:opacity-40"
          >
            {'\u5f00\u59cb\u5ba1\u6838'}
          </button>
          <button
            type="button"
            disabled={busy || !selected.size}
            onClick={() => bulkAction('defer')}
            className="rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent disabled:opacity-40"
          >
            {'\u5ef6\u540e\u5904\u7406'}
          </button>
          <button
            type="button"
            disabled={busy || !selected.size}
            onClick={() => bulkAction('reject')}
            className="rounded-md border border-red-400/40 px-3 py-2 text-xs text-red-200 hover:border-red-300 disabled:opacity-40"
          >
            {'\u62d2\u7edd\u6536\u5f55'}
          </button>
        </div>
      </div>
      {items.length === 0 ? (
        <p className="px-4 py-16 text-center text-sm text-text-muted">
          {'\u6ca1\u6709\u7b26\u5408\u6761\u4ef6\u7684\u8349\u7a3f'}
        </p>
      ) : (
        <div
          className={
            view === 'cards'
              ? 'grid gap-3 p-3 md:grid-cols-2 2xl:grid-cols-3'
              : 'divide-y divide-border-gold/30'
          }
        >
          {items.map((item) => (
            <InboxRow
              key={item.id}
              item={item}
              checked={selected.has(item.id)}
              onToggle={() => toggle(item.id)}
              view={view}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function InboxRow({
  item,
  checked,
  onToggle,
  view,
}: {
  item: InboxItem;
  checked: boolean;
  onToggle: () => void;
  view: 'list' | 'cards';
}) {
  const title = item.editorTitle || item.aiTitle || item.originalTitle;
  const target = item.targetType || item.aiTargetType;
  return (
    <article
      className={
        view === 'cards'
          ? 'grid min-w-0 grid-cols-[24px_minmax(0,1fr)] gap-3 rounded-md border border-border-gold/60 bg-bg-darker/40 p-4'
          : 'grid gap-3 px-4 py-4 lg:grid-cols-[24px_60px_minmax(0,1fr)_180px]'
      }
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        aria-label={`select ${title}`}
        className="mt-1 h-4 w-4 accent-[var(--color-accent)]"
      />
      <div className={view === 'cards' ? 'hidden' : undefined}>
        <span className="inline-flex min-w-9 justify-center rounded border border-accent/40 bg-accent/10 px-2 py-1 text-xs font-semibold text-accent">
          {item.priority}
        </span>
      </div>
      <div className="min-w-0">
        {view === 'cards' && item.thumbnailUrl && (
          // Candidate URLs are untrusted external references; errors simply hide the preview.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.thumbnailUrl}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className="mb-3 aspect-video w-full rounded object-cover"
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          {view === 'cards' && (
            <span className="inline-flex min-w-9 justify-center rounded border border-accent/40 bg-accent/10 px-2 py-1 text-xs font-semibold text-accent">
              {item.priority}
            </span>
          )}
          <Link
            href={`/admin/review/${item.id}`}
            className="min-w-0 text-sm font-medium text-text-primary hover:text-accent"
          >
            {title}
          </Link>
          {item.aiIsExclusive && (
            <span className="rounded border border-accent/30 px-1.5 py-0.5 text-xs text-accent">
              {'\u72ec\u5bb6\u5019\u9009'}
            </span>
          )}
          {item.duplicateOfId && (
            <span className="rounded border border-amber-400/30 px-1.5 py-0.5 text-xs text-amber-200">
              {'\u91cd\u590d'}{' '}
              {item.duplicateScore !== null ? `${Math.round(item.duplicateScore * 100)}%` : ''}
            </span>
          )}
        </div>
        <p className="mt-1 text-xs text-text-muted">
          {'\u539f\u9898\uff1a'}
          {item.originalTitle}
        </p>
        {item.aiSummary && (
          <p className="mt-2 line-clamp-2 text-sm leading-6 text-text-secondary">
            {item.aiSummary}
          </p>
        )}
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
          <span>
            {item.source?.name || item.originalSourceName} |{' '}
            {item.source?.platform || '\u672a\u914d\u7f6e\u5e73\u53f0'}
          </span>
          <span>
            {'\u539f\u59cb\u53d1\u5e03'} {formatHongKongDate(item.originalPublishedAt)}
          </span>
          <span>
            {'\u91c7\u96c6'} {formatHongKongDate(item.collectedAt)}
          </span>
          <span>
            {'\u7d20\u6750'} {item._count.assets}
          </span>
          {item.originalUrl && (
            <a
              href={item.originalUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="text-accent hover:text-accent-hover"
            >
              {'\u6253\u5f00\u539f\u6587'}
            </a>
          )}
        </div>
      </div>
      <div
        className={
          view === 'cards'
            ? 'col-span-2 flex items-start justify-between gap-3 border-t border-border-gold/30 pt-3'
            : 'flex items-start justify-between gap-3 lg:block lg:text-right'
        }
      >
        <div>
          <p className="text-xs text-text-secondary">{draftStatusLabel[item.status]}</p>
          <p className="mt-1 text-xs text-text-muted">
            {target ? targetTypeLabel[target] : '\u5f85\u5206\u7c7b'} | v{item.version}
          </p>
        </div>
        <Link
          href={`/admin/review/${item.id}`}
          className="inline-flex rounded-md border border-border-gold px-3 py-2 text-xs text-text-secondary hover:border-accent hover:text-accent lg:mt-3"
        >
          {'\u5ba1\u6838'}
        </Link>
      </div>
    </article>
  );
}
