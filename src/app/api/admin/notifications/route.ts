import { NextRequest, NextResponse } from 'next/server';
import { AdminNotificationType } from '@/generated/prisma/client';
import {
  listAdminNotifications,
  markAdminNotificationsRead,
  markAllAdminNotificationsRead,
  type NotificationReadFilter,
} from '@/lib/admin-notifications';
import { verifyAdmin } from '@/lib/auth';

function notificationType(value: string | null) {
  return value && Object.values(AdminNotificationType).includes(value as AdminNotificationType)
    ? (value as AdminNotificationType)
    : undefined;
}

function readFilter(value: string | null): NotificationReadFilter {
  return value === 'read' || value === 'unread' ? value : 'all';
}

export async function GET(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  const params = request.nextUrl.searchParams;
  const rawType = params.get('type');
  const type = notificationType(rawType);
  if (rawType && !type) {
    return NextResponse.json({ error: '通知类型无效' }, { status: 400 });
  }
  const data = await listAdminNotifications(admin.adminId, {
    type,
    read: readFilter(params.get('read')),
    page: Number(params.get('page')) || 1,
    pageSize: Number(params.get('pageSize')) || 25,
  });
  return NextResponse.json({ data }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PATCH(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: '请求正文必须是对象' }, { status: 400 });
  }

  try {
    if (body.all === true) {
      const rawType = typeof body.type === 'string' ? body.type : null;
      const type = notificationType(rawType);
      if (rawType && !type) {
        return NextResponse.json({ error: '通知类型无效' }, { status: 400 });
      }
      const result = await markAllAdminNotificationsRead(admin.adminId, type);
      return NextResponse.json({ data: result });
    }

    if (!Array.isArray(body.ids) || body.ids.some((id: unknown) => typeof id !== 'string')) {
      return NextResponse.json({ error: 'ids 必须是字符串数组' }, { status: 400 });
    }
    if (body.ids.length === 0 || body.ids.length > 100) {
      return NextResponse.json({ error: '单次必须选择 1 至 100 条通知' }, { status: 400 });
    }
    const result = await markAdminNotificationsRead(admin.adminId, body.ids);
    return NextResponse.json({ data: result });
  } catch (error) {
    console.error('Admin notification update failed:', error);
    return NextResponse.json({ error: '标记已读失败' }, { status: 500 });
  }
}
