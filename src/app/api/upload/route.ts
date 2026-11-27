import { NextRequest, NextResponse } from 'next/server';
import { MediaCategory, MediaType } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { deleteFile, getPresignedUploadUrlForKey } from '@/lib/r2';
import { authenticateUploadActor, authorizeUploadPurpose, isUploadAuthError } from './upload-auth';
import {
  createPurposeUploadKey,
  hasAllowedFileSignature,
  MAX_DIRECT_UPLOAD_REQUEST_BYTES,
  parseUploadPurpose,
  validateRequestContentLength,
  validateUploadFile,
} from './upload-policy';

export const dynamic = 'force-dynamic';

function getMediaType(mimeType: string): MediaType {
  if (mimeType.startsWith('image/')) return MediaType.IMAGE;
  if (mimeType.startsWith('video/')) return MediaType.VIDEO;
  if (mimeType.startsWith('audio/')) return MediaType.AUDIO;
  return MediaType.FILE;
}

function getMediaCategory(mimeType: string): MediaCategory {
  if (mimeType.startsWith('image/')) return MediaCategory.IMAGE;
  if (mimeType.startsWith('video/')) return MediaCategory.VIDEO;
  if (mimeType.startsWith('audio/')) return MediaCategory.AUDIO;
  return MediaCategory.IMAGE;
}

type DirectFKConfig = { model: string; fkField: string };
type ManyToManyConfig = { model: string; relationField: string };

const DIRECT_FK_MAP: Record<string, DirectFKConfig> = {
  'production:poster': { model: 'production', fkField: 'posterId' },
  'performance:poster': { model: 'performance', fkField: 'posterId' },
  'album:cover': { model: 'album', fkField: 'coverId' },
  'magazine:cover': { model: 'magazine', fkField: 'coverId' },
  'interview:media': { model: 'interview', fkField: 'originalMediaId' },
  'interview:cover': { model: 'interview', fkField: 'coverImageId' },
  'livestream:cover': { model: 'livestream', fkField: 'coverImageId' },
  'endorsement:cover': { model: 'endorsement', fkField: 'coverImageId' },
};

const MANY_TO_MANY_MAP: Record<string, ManyToManyConfig> = {
  'production:gallery': { model: 'production', relationField: 'gallery' },
  'performance:gallery': { model: 'performance', relationField: 'gallery' },
  'socialPost:media': { model: 'socialPost', relationField: 'mediaItems' },
  'endorsement:media': { model: 'endorsement', relationField: 'media' },
  'sighting:media': { model: 'sighting', relationField: 'mediaItems' },
  'guestbook:images': { model: 'guestbook', relationField: 'images' },
  'magazine:scans': { model: 'magazine', relationField: 'scans' },
  'livestream:media': { model: 'livestream', relationField: 'media' },
  'newsArticle:media': { model: 'newsArticle', relationField: 'mediaItems' },
  'interview:gallery': { model: 'interview', relationField: 'gallery' },
};

async function findRecord(model: string, id: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const delegate = (prisma as any)[model];
  if (!delegate) return null;
  return delegate.findUnique({ where: { id } });
}

export async function POST(request: NextRequest) {
  let uploadedKey: string | null = null;

  try {
    const actor = await authenticateUploadActor(request);
    if (isUploadAuthError(actor)) return actor;

    const requestSizeError = validateRequestContentLength(
      request.headers.get('content-length'),
      MAX_DIRECT_UPLOAD_REQUEST_BYTES,
    );
    if (requestSizeError) {
      return NextResponse.json({ error: requestSizeError }, { status: 413 });
    }

    const formData = await request.formData();
    const purpose = parseUploadPurpose(formData.get('purpose'));
    if (!purpose) {
      return NextResponse.json(
        { error: 'purpose 必须是 avatar、guestbook 或 admin-content' },
        { status: 400 },
      );
    }

    const authorizationError = authorizeUploadPurpose(actor, purpose);
    if (authorizationError) return authorizationError;

    const file = formData.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: '未提供文件' }, { status: 400 });
    }

    const validationError = validateUploadFile(purpose, file.type, file.size);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    const target = formData.get('target');
    const targetId = formData.get('targetId');
    const relation = formData.get('relation');
    const wantsBind = Boolean(target || targetId || relation);

    if (purpose !== 'admin-content' && wantsBind) {
      return NextResponse.json({ error: '普通用户上传不能绑定正式内容' }, { status: 403 });
    }

    if (
      wantsBind &&
      (typeof target !== 'string' || typeof targetId !== 'string' || typeof relation !== 'string')
    ) {
      return NextResponse.json(
        { error: 'target、targetId、relation 必须同时提供' },
        { status: 400 },
      );
    }

    const bindKey = `${target}:${relation}`;
    const directConfig = typeof target === 'string' ? DIRECT_FK_MAP[bindKey] : null;
    const m2mConfig = typeof target === 'string' ? MANY_TO_MANY_MAP[bindKey] : null;

    if (wantsBind && !directConfig && !m2mConfig) {
      return NextResponse.json(
        { error: `不支持的 target + relation 组合: ${target}:${relation}` },
        { status: 400 },
      );
    }

    const modelName = directConfig?.model ?? m2mConfig?.model;
    if (wantsBind && modelName) {
      const record = await findRecord(modelName, targetId as string);
      if (!record) {
        return NextResponse.json(
          { error: `${target} 记录不存在（id: ${targetId}）` },
          { status: 404 },
        );
      }
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    if (!hasAllowedFileSignature(file.type, buffer)) {
      return NextResponse.json({ error: '文件内容与声明类型不一致' }, { status: 400 });
    }

    const key = createPurposeUploadKey(purpose, actor.id, file.name);
    const upload = await getPresignedUploadUrlForKey(key, file.type);
    const uploadResponse = await fetch(upload.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type },
      body: new Uint8Array(buffer),
    });

    if (!uploadResponse.ok) {
      console.error('R2 direct upload failed:', uploadResponse.status, uploadResponse.statusText);
      return NextResponse.json({ error: '对象存储上传失败' }, { status: 502 });
    }
    uploadedKey = key;

    if (purpose === 'avatar') {
      return NextResponse.json({
        success: true,
        purpose,
        key,
        url: upload.publicUrl,
      });
    }

    const width = Number(formData.get('width'));
    const height = Number(formData.get('height'));
    const duration = Number(formData.get('duration'));
    const mediaData = {
      type: getMediaType(file.type),
      category: getMediaCategory(file.type),
      mediaTag:
        purpose === 'guestbook'
          ? 'guestbook-upload'
          : (formData.get('mediaTag') as string | null) || undefined,
      url: upload.publicUrl,
      filename: file.name,
      mimeType: file.type,
      size: file.size,
      uploadedBy: actor.id,
      thumbnailUrl:
        purpose === 'admin-content'
          ? (formData.get('thumbnailUrl') as string | null) || undefined
          : undefined,
      width: purpose === 'admin-content' && Number.isFinite(width) && width > 0 ? width : undefined,
      height:
        purpose === 'admin-content' && Number.isFinite(height) && height > 0 ? height : undefined,
      duration:
        purpose === 'admin-content' && Number.isFinite(duration) && duration > 0
          ? duration
          : undefined,
      alt:
        purpose === 'admin-content'
          ? (formData.get('alt') as string | null) || undefined
          : undefined,
      caption:
        purpose === 'admin-content'
          ? (formData.get('caption') as string | null) || undefined
          : undefined,
    };

    const media = await prisma.$transaction(async (tx) => {
      const created = await tx.media.create({ data: mediaData });

      if (wantsBind && modelName) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const delegate = (tx as any)[modelName];
        if (directConfig) {
          await delegate.update({
            where: { id: targetId },
            data: { [directConfig.fkField]: created.id },
          });
        } else if (m2mConfig) {
          await delegate.update({
            where: { id: targetId },
            data: {
              [m2mConfig.relationField]: { connect: { id: created.id } },
            },
          });
        }
      }

      return created;
    });

    return NextResponse.json({
      success: true,
      purpose,
      key,
      url: upload.publicUrl,
      media,
    });
  } catch (error) {
    if (uploadedKey) {
      await deleteFile(uploadedKey).catch((cleanupError) => {
        console.error('Upload cleanup failed:', cleanupError);
      });
    }
    console.error('Upload error:', error);
    return NextResponse.json({ error: '上传失败' }, { status: 500 });
  }
}
