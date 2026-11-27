import { NextRequest, NextResponse } from 'next/server';
import {
  IngestionDraftStatus,
  IngestionPriority,
  IngestionTargetType,
  Prisma,
} from '@/generated/prisma/client';
import { verifyAdmin } from '@/lib/auth';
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

function enumValue<T extends Record<string, string>>(values: T, value: string | null) {
  return value && Object.values(values).includes(value) ? (value as T[keyof T]) : undefined;
}

export async function GET(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  const params = request.nextUrl.searchParams;
  const page = Math.max(1, Number(params.get('page')) || 1);
  const pageSize = Math.min(50, Math.max(1, Number(params.get('pageSize')) || 20));
  const status = enumValue(IngestionDraftStatus, params.get('status'));
  const targetType = enumValue(IngestionTargetType, params.get('targetType'));
  const priority = enumValue(IngestionPriority, params.get('priority'));
  const sourceId = params.get('sourceId') || undefined;
  const search = params.get('search')?.trim().slice(0, 200);
  const sort = params.get('sort') || 'collected_desc';

  const where: Prisma.IngestionDraftWhereInput = {
    ...(status ? { status } : {}),
    ...(targetType ? { targetType } : {}),
    ...(priority ? { priority } : {}),
    ...(sourceId ? { sourceId } : {}),
    ...(search
      ? {
          OR: [
            { originalTitle: { contains: search, mode: 'insensitive' } },
            { aiTitle: { contains: search, mode: 'insensitive' } },
            { editorTitle: { contains: search, mode: 'insensitive' } },
            { originalSourceName: { contains: search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const [items, totalCount, sources] = await Promise.all([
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
        version: true,
        source: { select: { id: true, name: true, platform: true } },
        _count: { select: { assets: true } },
      },
    }),
    prisma.ingestionDraft.count({ where }),
    prisma.ingestionSource.findMany({
      where: { drafts: { some: {} } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, platform: true },
    }),
  ]);

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  return NextResponse.json({
    data: {
      items,
      pagination: { page, pageSize, totalCount, totalPages, hasMore: page < totalPages },
      filters: { sources },
    },
  });
}
