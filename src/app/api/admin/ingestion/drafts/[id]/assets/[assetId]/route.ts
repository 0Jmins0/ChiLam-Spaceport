import { NextRequest, NextResponse } from 'next/server';
import { verifyAdmin } from '@/lib/auth';
import { reviewIngestionAsset } from '@/lib/ingestion/asset-service';
import { ingestionErrorResponse } from '../../../../error-response';

interface RouteContext {
  params: Promise<{ id: string; assetId: string }>;
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { id, assetId } = await params;
    const result = await reviewIngestionAsset(id, assetId, admin.adminId, await request.json());
    return NextResponse.json({ data: result });
  } catch (error) {
    return ingestionErrorResponse(error);
  }
}
