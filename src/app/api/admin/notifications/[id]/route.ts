import { NextRequest, NextResponse } from 'next/server';
import { markAdminNotificationRead } from '@/lib/admin-notifications';
import { verifyAdmin } from '@/lib/auth';

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  const { id } = await params;
  const result = await markAdminNotificationRead(admin.adminId, id);
  return NextResponse.json({ data: result });
}
