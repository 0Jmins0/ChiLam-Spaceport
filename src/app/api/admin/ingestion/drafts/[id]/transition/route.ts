import { NextRequest, NextResponse } from 'next/server';
import { verifyAdmin } from '@/lib/auth';
import { transitionIngestionDraft } from '@/lib/ingestion/draft-service';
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
    const draft = await transitionIngestionDraft(id, admin.adminId, body);
    return NextResponse.json({ data: draft });
  } catch (error) {
    return ingestionErrorResponse(error);
  }
}
