import { NextRequest, NextResponse } from 'next/server';
import { getPresignedUploadUrlForKey } from '@/lib/r2';
import { authenticateUpload, isUploadAuthError } from '../upload-auth';
import {
  createPurposeUploadKey,
  parseUploadPurpose,
  validateUploadFile,
} from '../upload-policy';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const purpose = parseUploadPurpose(body.purpose);
    if (!purpose) {
      return NextResponse.json(
        { error: 'purpose 必须是 avatar、guestbook 或 admin-content' },
        { status: 400 },
      );
    }

    const actor = await authenticateUpload(request, purpose);
    if (isUploadAuthError(actor)) return actor;

    const { filename, mimeType, fileSize } = body;
    if (typeof filename !== 'string' || !filename.trim()) {
      return NextResponse.json({ error: '请提供 filename' }, { status: 400 });
    }

    const validationError = validateUploadFile(purpose, mimeType, fileSize);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    const key = createPurposeUploadKey(purpose, actor.id, filename);
    const result = await getPresignedUploadUrlForKey(key, mimeType);

    return NextResponse.json({
      success: true,
      purpose,
      key: result.key,
      uploadUrl: result.uploadUrl,
      publicUrl: result.publicUrl,
    });
  } catch (error) {
    console.error('Presign error:', error);
    return NextResponse.json({ error: '生成上传链接失败' }, { status: 500 });
  }
}
