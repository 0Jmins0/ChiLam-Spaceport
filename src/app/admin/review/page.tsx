import Link from 'next/link';
import {
  IngestionDraftStatus,
  IngestionPriority,
  IngestionTargetType,
  Prisma,
} from '@/generated/prisma/client';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { InboxList } from '@/components/admin/ingestion/InboxList';
import { ReviewFilters } from '@/components/admin/ingestion/ReviewFilters';
import { prisma } from '@/lib/db';

const SORTS = {
  collected_desc: { collectedAt: 'desc' },
  collected_asc: { collectedAt: 'asc' },
  published_desc: { originalPublishedAt: { sort: 'desc', nulls: 'last' } },
  priority: [{ priority: 'asc' }, { collectedAt: 'desc' }],
} satisfies Record<
  string,
  Prisma.IngestionDraftOrderByWithRelationInput | Prisma.IngestionDraftOrderByWithRelationInput[]
>;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

function enumValue<T extends Record<string, string>>(values: T, value?: string) {
  return value && Object.values(values).includes(value) ? (value as T[keyof T]) : undefined;
}

function buildPageHref(params: Record<string, string | undefined>, page: number) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value);
  search.set('page', String(page));
  return `/admin/review?${search.toString()}`;
}

export default async function AdminReviewPage({ searchParams }: { searchParams: SearchParams }) {
  const raw = await searchParams;
  const page = Math.max(1, Number(first(raw.page)) || 1);
  const pageSize = 20;
  const statusValue = first(raw.status);
  const targetValue = first(raw.targetType);
  const priorityValue = first(raw.priority);
  const sourceId = first(raw.sourceId);
  const platform = first(raw.platform)?.trim().slice(0, 100);
  const view = first(raw.view) === 'cards' ? 'cards' : 'list';
  const searchText = first(raw.search)?.trim().slice(0, 200);
  const sort = first(raw.sort) || 'collected_desc';
  const status = enumValue(IngestionDraftStatus, statusValue);
  const targetType = enumValue(IngestionTargetType, targetValue);
  const priority = enumValue(IngestionPriority, priorityValue);
  const conditions: Prisma.IngestionDraftWhereInput[] = [];
  if (targetType) {
    conditions.push({
      OR: [{ targetType }, { targetType: null, aiTargetType: targetType }],
    });
  }
  if (searchText) {
    conditions.push({
      OR: [
        { originalTitle: { contains: searchText, mode: 'insensitive' } },
        { aiTitle: { contains: searchText, mode: 'insensitive' } },
        { editorTitle: { contains: searchText, mode: 'insensitive' } },
        { originalSourceName: { contains: searchText, mode: 'insensitive' } },
      ],
    });
  }
  if (platform) {
    conditions.push({
      OR: [{ originalPlatform: platform }, { source: { platform } }],
    });
  }
  const where: Prisma.IngestionDraftWhereInput = {
    ...(status ? { status } : {}),
    ...(priority ? { priority } : {}),
    ...(sourceId ? { sourceId } : {}),
    ...(conditions.length ? { AND: conditions } : {}),
  };

  const [drafts, totalCount, sources, platformRows] = await Promise.all([
    prisma.ingestionDraft.findMany({
      where,
      orderBy: SORTS[sort as keyof typeof SORTS] || SORTS.collected_desc,
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        originalTitle: true,
        aiTitle: true,
        editorTitle: true,
        originalSourceName: true,
        originalUrl: true,
        originalPublishedAt: true,
        collectedAt: true,
        targetType: true,
        aiTargetType: true,
        priority: true,
        status: true,
        aiSummary: true,
        aiIsExclusive: true,
        duplicateOfId: true,
        duplicateScore: true,
        version: true,
        source: { select: { id: true, name: true, platform: true } },
        assets: {
          where: { type: 'IMAGE' },
          orderBy: [{ isCover: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
          take: 1,
          select: { originalUrl: true },
        },
        _count: { select: { assets: true } },
      },
    }),
    prisma.ingestionDraft.count({ where }),
    prisma.ingestionSource.findMany({
      where: { drafts: { some: {} } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, platform: true },
    }),
    prisma.ingestionSource.findMany({
      where: { drafts: { some: {} } },
      distinct: ['platform'],
      orderBy: { platform: 'asc' },
      select: { platform: true },
    }),
  ]);
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const filterParams = {
    status: statusValue,
    targetType: targetValue,
    priority: priorityValue,
    sourceId,
    platform,
    search: searchText,
    sort,
    view,
  };
  return (
    <>
      <AdminPageHeader
        eyebrow="INGESTION REVIEW"
        title={'AI \u5f85\u5ba1\u6838\u6536\u4ef6\u7bb1'}
        description={
          '\u67e5\u770b\u6765\u6e90\u3001AI \u5efa\u8bae\u3001\u91cd\u590d\u7ebf\u7d22\u548c\u5019\u9009\u7d20\u6750\uff1b\u4eba\u5de5\u4fdd\u5b58\u4e0d\u4f1a\u81ea\u52a8\u53d1\u5e03\u3002'
        }
      />
      <ReviewFilters
        values={filterParams}
        sources={sources}
        platforms={platformRows.map((row) => row.platform)}
      />
      <InboxList
        view={view}
        items={drafts.map((draft) => ({
          ...draft,
          thumbnailUrl: draft.assets[0]?.originalUrl || null,
          originalPublishedAt: draft.originalPublishedAt?.toISOString() || null,
          collectedAt: draft.collectedAt.toISOString(),
        }))}
        totalCount={totalCount}
      />
      {totalPages > 1 && (
        <nav
          className="mt-4 flex items-center justify-between text-sm text-text-muted"
          aria-label="review pagination"
        >
          <span>
            {'\u7b2c'} {page} / {totalPages} {'\u9875'}
          </span>
          <div className="flex gap-2">
            {page > 1 && (
              <Link
                href={buildPageHref(filterParams, page - 1)}
                className="rounded-md border border-border-gold px-3 py-2 hover:border-accent hover:text-accent"
              >
                {'\u4e0a\u4e00\u9875'}
              </Link>
            )}
            {page < totalPages && (
              <Link
                href={buildPageHref(filterParams, page + 1)}
                className="rounded-md border border-border-gold px-3 py-2 hover:border-accent hover:text-accent"
              >
                {'\u4e0b\u4e00\u9875'}
              </Link>
            )}
          </div>
        </nav>
      )}
    </>
  );
}
