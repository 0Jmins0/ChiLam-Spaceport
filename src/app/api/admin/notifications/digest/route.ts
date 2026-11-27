import { NextRequest, NextResponse } from 'next/server';
import { generateDailyDigestNotification } from '@/lib/admin-notifications';
import { verifyAdmin } from '@/lib/auth';

export async function POST(request: NextRequest) {
  const admin = await verifyAdmin(request);
  if (!admin) return NextResponse.json({ error: '未授权访问' }, { status: 401 });

  try {
    const data = await generateDailyDigestNotification();
    return NextResponse.json({ data });
  } catch (error) {
    console.error('Daily admin digest generation failed:', error);
    return NextResponse.json({ error: '生成日报失败' }, { status: 500 });
  }
}
