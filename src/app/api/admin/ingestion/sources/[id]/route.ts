import { NextRequest, NextResponse } from 'next/server';
import { IngestionActorType, IngestionAuditAction, Prisma } from '@/generated/prisma/client';
import { verifyAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { buildSourceUpdateInput, SourceValidationError } from '@/lib/ingestion/source-service';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { id } = await params;
    const data = buildSourceUpdateInput(await request.json());
    const source = await prisma.$transaction(async (tx) => {
      const updated = await tx.ingestionSource.update({ where: { id }, data });
      await tx.ingestionAudit.create({
        data: {
          sourceId: updated.id,
          actorType: IngestionActorType.ADMIN,
          actorUserId: admin.adminId,
          action: IngestionAuditAction.EDITED,
          metadata: {
            event: 'ingestion_source.updated',
            fields: Object.keys(data),
            status: updated.status,
          },
        },
      });
      return updated;
    });
    return NextResponse.json({ data: source });
  } catch (error) {
    if (error instanceof SourceValidationError)
      return NextResponse.json(
        { error: { code: 'VALIDATION_ERROR', message: error.message } },
        { status: 400 },
      );
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025')
      return NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'Source not found' } },
        { status: 404 },
      );
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
      return NextResponse.json(
        { error: { code: 'SOURCE_CONFLICT', message: 'Source URL already exists' } },
        { status: 409 },
      );
    console.error('Update ingestion source failed:', error);
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } },
      { status: 500 },
    );
  }
}
