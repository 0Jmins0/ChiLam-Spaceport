import Link from 'next/link';
import { IngestionActorType, IngestionAuditAction, Prisma } from '@/generated/prisma/client';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import {
  draftStatusLabel,
  formatHongKongDate,
} from '@/components/admin/ingestion/ingestion-display';
import { prisma } from '@/lib/db';

const PAGE_SIZE = 50;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

function enumValue<T extends Record<string, string>>(values: T, value?: string) {
  return value && Object.values(values).includes(value) ? (value as T[keyof T]) : undefined;
}

function pageHref(action: string | undefined, actorType: string | undefined, page: number) {
  const search = new URLSearchParams();
  if (action) search.set('action', action);
  if (actorType) search.set('actorType', actorType);
  search.set('page', String(page));
  return `/admin/audit?${search.toString()}`;
}

function actorName(item: {
  actorType: IngestionActorType;
  actorUser: { displayName: string | null; username: string } | null;
  agentCredential: { name: string; keyId: string } | null;
}) {
  if (item.actorUser) return item.actorUser.displayName || item.actorUser.username;
  if (item.agentCredential) return `${item.agentCredential.name} (${item.agentCredential.keyId})`;
  return item.actorType;
}

function jsonPreview(value: Prisma.JsonValue | null) {
  if (value === null) return null;
  const text = JSON.stringify(value, null, 2);
  return text.length > 1600 ? `${text.slice(0, 1600)}\n...` : text;
}

export default async function AdminAuditPage({ searchParams }: { searchParams: SearchParams }) {
  const raw = await searchParams;
  const page = Math.max(1, Number(first(raw.page)) || 1);
  const actionValue = first(raw.action);
  const actorTypeValue = first(raw.actorType);
  const action = enumValue(IngestionAuditAction, actionValue);
  const actorType = enumValue(IngestionActorType, actorTypeValue);
  const where: Prisma.IngestionAuditWhereInput = {
    ...(action ? { action } : {}),
    ...(actorType ? { actorType } : {}),
  };

  const [items, totalCount] = await Promise.all([
    prisma.ingestionAudit.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: {
        draft: {
          select: { id: true, originalTitle: true, editorTitle: true, status: true, version: true },
        },
        source: { select: { id: true, name: true, platform: true } },
        actorUser: { select: { displayName: true, username: true } },
        agentCredential: { select: { name: true, keyId: true } },
      },
    }),
    prisma.ingestionAudit.count({ where }),
  ]);
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  return (
    <>
      <AdminPageHeader
        eyebrow="INGESTION AUDIT"
        title="审计记录"
        description="集中追溯采集、AI 处理、人工审核、素材提升与正式发布动作。此页面只读。"
      />

      <form className="mb-4 grid gap-3 border-b border-border-gold/40 pb-4 sm:grid-cols-[1fr_1fr_auto]">
        <label className="grid gap-1 text-xs text-text-muted">
          动作
          <select
            name="action"
            defaultValue={actionValue || ''}
            className="h-9 rounded-md border border-border-gold bg-bg-darker px-2 text-sm text-text-secondary outline-none focus:border-accent"
          >
            <option value="">全部动作</option>
            {Object.values(IngestionAuditAction).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-xs text-text-muted">
          操作者类型
          <select
            name="actorType"
            defaultValue={actorTypeValue || ''}
            className="h-9 rounded-md border border-border-gold bg-bg-darker px-2 text-sm text-text-secondary outline-none focus:border-accent"
          >
            <option value="">全部类型</option>
            {Object.values(IngestionActorType).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="self-end rounded-md border border-border-gold px-4 py-2 text-sm text-text-primary hover:border-accent hover:text-accent"
        >
          筛选
        </button>
      </form>

      <div className="space-y-3">
        {items.length === 0 && (
          <p className="border-y border-border-gold/40 py-8 text-center text-sm text-text-muted">
            暂无符合条件的审计记录。
          </p>
        )}
        {items.map((item) => {
          const details = jsonPreview(item.changes ?? item.metadata);
          const title = item.draft?.editorTitle || item.draft?.originalTitle;
          return (
            <article key={item.id} className="border-b border-border-gold/35 pb-4">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted">
                <strong className="text-sm font-medium text-accent">{item.action}</strong>
                <span>{formatHongKongDate(item.createdAt)}</span>
                <span>{actorName(item)}</span>
                {item.fromStatus && item.toStatus && (
                  <span>
                    {draftStatusLabel[item.fromStatus]} {' -> '} {draftStatusLabel[item.toStatus]}
                  </span>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                {item.draft ? (
                  <Link
                    href={`/admin/review/${item.draft.id}`}
                    className="text-text-primary hover:text-accent"
                  >
                    {title || item.draft.id}
                  </Link>
                ) : (
                  <span className="text-text-muted">未关联草稿</span>
                )}
                {item.draft && (
                  <span className="text-xs text-text-muted">
                    {draftStatusLabel[item.draft.status]} · v
                    {item.draftVersion ?? item.draft.version}
                  </span>
                )}
                {item.source && (
                  <span className="text-xs text-text-muted">
                    {item.source.name} · {item.source.platform}
                  </span>
                )}
              </div>
              {details && (
                <details className="mt-2 text-xs text-text-muted">
                  <summary className="cursor-pointer hover:text-accent">变更详情</summary>
                  <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all border-l border-border-gold/40 pl-3 text-[11px] leading-5">
                    {details}
                  </pre>
                </details>
              )}
            </article>
          );
        })}
      </div>

      {totalPages > 1 && (
        <nav
          className="mt-5 flex items-center justify-between text-sm text-text-muted"
          aria-label="audit pagination"
        >
          <span>
            第 {page} / {totalPages} 页，共 {totalCount} 条
          </span>
          <div className="flex gap-2">
            {page > 1 && (
              <Link
                href={pageHref(actionValue, actorTypeValue, page - 1)}
                className="rounded-md border border-border-gold px-3 py-2 hover:border-accent hover:text-accent"
              >
                上一页
              </Link>
            )}
            {page < totalPages && (
              <Link
                href={pageHref(actionValue, actorTypeValue, page + 1)}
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
