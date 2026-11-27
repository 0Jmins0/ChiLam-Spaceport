import { NextRequest, NextResponse } from 'next/server';
import { ingestionErrorResponse } from '@/app/api/admin/ingestion/error-response';
import { verifyAdmin } from '@/lib/auth';
import { queueAssetAcquisition } from '@/lib/ingestion/acquisition-service';

interface RouteContext {
  params: Promise<{ id: string; assetId: string }>;
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { id, assetId } = await params;
    const body = await request.json();
    const result = await queueAssetAcquisition(id, assetId, admin.adminId, body?.draftVersion);
    return NextResponse.json({ data: result });
  } catch (error) {
    return ingestionErrorResponse(error);
  }
}
