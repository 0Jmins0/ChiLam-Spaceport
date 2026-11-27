import { NextRequest, NextResponse } from 'next/server';
import { IngestionActorType, IngestionAuditAction, Prisma } from '@/generated/prisma/client';
import { verifyAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { buildSourceCreateInput, SourceValidationError } from '@/lib/ingestion/source-service';

export async function GET(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const sources = await prisma.ingestionSource.findMany({
    orderBy: [{ priority: 'asc' }, { name: 'asc' }],
    include: {
      _count: { select: { drafts: true, runs: true } },
      runs: { orderBy: { startedAt: 'desc' }, take: 1 },
    },
  });
  return NextResponse.json({ data: sources });
}

export async function POST(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const data = buildSourceCreateInput(await request.json());
    const source = await prisma.$transaction(async (tx) => {
      const created = await tx.ingestionSource.create({ data });
      await tx.ingestionAudit.create({
        data: {
          sourceId: created.id,
          actorType: IngestionActorType.ADMIN,
          actorUserId: admin.adminId,
          action: IngestionAuditAction.EDITED,
          metadata: {
            event: 'ingestion_source.created',
            key: created.key,
            status: created.status,
          },
        },
      });
      return created;
    });
    return NextResponse.json({ data: source }, { status: 201 });
  } catch (error) {
    if (error instanceof SourceValidationError)
      return NextResponse.json(
        { error: { code: 'VALIDATION_ERROR', message: error.message } },
        { status: 400 },
      );
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
      return NextResponse.json(
        { error: { code: 'SOURCE_CONFLICT', message: 'Source key or URL already exists' } },
        { status: 409 },
      );
    console.error('Create ingestion source failed:', error);
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } },
      { status: 500 },
    );
  }
}
