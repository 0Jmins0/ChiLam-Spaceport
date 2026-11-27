import { NextResponse } from 'next/server';
import { verifyAdmin, verifyUser } from '@/lib/auth';
import type { UploadPurpose } from './upload-policy';

export type UploadActor = {
  id: string;
};

export async function authenticateUpload(
  request: Request,
  purpose: UploadPurpose,
): Promise<UploadActor | NextResponse> {
  if (purpose === 'admin-content') {
    const admin = await verifyAdmin(request);
    if (!admin) {
      return NextResponse.json({ error: '未授权访问' }, { status: 401 });
    }
    return { id: admin.adminId };
  }

  const user = await verifyUser(request);
  if (!user) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  return { id: user.userId };
}

export function isUploadAuthError(
  result: UploadActor | NextResponse,
): result is NextResponse {
  return result instanceof NextResponse;
}
