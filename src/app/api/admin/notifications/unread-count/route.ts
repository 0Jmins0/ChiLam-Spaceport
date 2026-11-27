import { NextRequest, NextResponse } from 'next/server';
import { getAdminUnreadNotificationCount } from '@/lib/admin-notifications';
import { verifyAdmin } from '@/lib/auth';

export async function GET(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  const unreadCount = await getAdminUnreadNotificationCount(admin.adminId);
  return NextResponse.json({ data: { unreadCount } }, { headers: { 'Cache-Control': 'no-store' } });
}
