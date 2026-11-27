import { NextRequest, NextResponse } from 'next/server';
import schema from '../../../../../../../contracts/ingestion-v1.schema.json';
import { verifyAdmin } from '@/lib/auth';

export async function GET(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(schema, {
    headers: {
      'Cache-Control': 'private, no-store',
      'Content-Disposition': 'inline; filename=ingestion-v1.schema.json',
    },
  });
}
