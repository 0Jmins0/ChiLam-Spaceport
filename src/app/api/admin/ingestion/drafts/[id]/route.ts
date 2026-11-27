import { NextRequest, NextResponse } from 'next/server';
import { verifyAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { updateIngestionDraft } from '@/lib/ingestion/draft-service';
import { ingestionErrorResponse } from '../../error-response';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  const { id } = await params;
  const draft = await prisma.ingestionDraft.findUnique({
    where: { id },
    include: {
      source: { select: { id: true, name: true, platform: true } },
      duplicateOf: { select: { id: true, originalTitle: true, status: true } },
      assets: { orderBy: [{ isCover: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }] },
      publication: true,
      audits: { orderBy: { createdAt: 'desc' }, take: 50 },
      revisions: { orderBy: { version: 'desc' }, take: 20 },
    },
  });
  if (!draft)
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: '草稿不存在' } },
      { status: 404 },
    );
  return NextResponse.json({ data: draft });
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  try {
    const { id } = await params;
    const body = await request.json();
    const draft = await updateIngestionDraft(id, admin.adminId, body);
    return NextResponse.json({ data: draft });
  } catch (error) {
    return ingestionErrorResponse(error);
  }
}
