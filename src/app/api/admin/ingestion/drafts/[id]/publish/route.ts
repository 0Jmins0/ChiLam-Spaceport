import { NextRequest, NextResponse } from 'next/server';
import { IngestionDraftStatus } from '@/generated/prisma/client';
import { verifyAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { transitionIngestionDraft } from '@/lib/ingestion/draft-service';
import { publishDraft } from '@/lib/ingestion/publication';
import { ingestionErrorResponse } from '../../../error-response';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  try {
    const { id } = await params;
    const body = await request.json();
    if (!Number.isInteger(body?.version) || body.version < 1) {
      return NextResponse.json(
        { error: { code: 'VALIDATION_ERROR', message: 'version 必须是正整数' } },
        { status: 400 },
      );
    }

    let version = body.version as number;
    const current = await prisma.ingestionDraft.findUnique({
      where: { id },
      select: { status: true, version: true },
    });
    if (!current) {
      return NextResponse.json(
        { error: { code: 'NOT_FOUND', message: '草稿不存在' } },
        { status: 404 },
      );
    }
    if (current.version !== version && current.status !== IngestionDraftStatus.PUBLISHED) {
      return NextResponse.json(
        { error: { code: 'VERSION_CONFLICT', message: '草稿已被其他操作更新' } },
        { status: 409 },
      );
    }

    if (current.status === IngestionDraftStatus.IN_REVIEW) {
      const approved = await transitionIngestionDraft(id, admin.adminId, {
        version,
        action: 'approve',
      });
      version = approved.version;
    }

    const result = await publishDraft(id, admin.adminId, version);
    return NextResponse.json({ data: result });
  } catch (error) {
    return ingestionErrorResponse(error);
  }
}
