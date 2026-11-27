import { NextResponse } from 'next/server';
import { verifyUser } from '@/lib/auth';
import type { UploadPurpose } from './upload-policy';

export type UploadActor = {
  id: string;
  role: 'USER' | 'ADMIN';
};

export async function authenticateUploadActor(
  request: Request,
): Promise<UploadActor | NextResponse> {
  const user = await verifyUser(request);
  if (!user) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  return { id: user.userId, role: user.role === 'ADMIN' ? 'ADMIN' : 'USER' };
}

export function authorizeUploadPurpose(
  actor: UploadActor,
  purpose: UploadPurpose,
): NextResponse | null {
  if (purpose === 'admin-content' && actor.role !== 'ADMIN') {
    return NextResponse.json({ error: '未授权访问' }, { status: 403 });
  }
  return null;
}

export function isUploadAuthError(result: UploadActor | NextResponse): result is NextResponse {
  return result instanceof NextResponse;
}
