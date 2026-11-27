import { NextRequest, NextResponse } from 'next/server';
import { MediaCategory, MediaType } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { authenticateUploadActor, authorizeUploadPurpose, isUploadAuthError } from '../upload-auth';
import {
  hasAllowedFileSignature,
  isPurposeUploadUrl,
  MAX_UPLOAD_JSON_REQUEST_BYTES,
  parseUploadPurpose,
  validateRequestContentLength,
  validateUploadFile,
} from '../upload-policy';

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

async function verifyUploadedObject(
  url: string,
  mimeType: string,
  size: number,
): Promise<string | null> {
  const headResponse = await fetch(url, { method: 'HEAD', cache: 'no-store' });
  if (!headResponse.ok) return '上传对象不存在或无法访问';

  const actualSize = Number(headResponse.headers.get('content-length'));
  if (!Number.isInteger(actualSize) || actualSize !== size) {
    return '上传对象大小与确认请求不一致';
  }

  const actualMimeType = headResponse.headers.get('content-type')?.split(';')[0].trim();
  if (actualMimeType && actualMimeType !== mimeType) {
    return '上传对象类型与确认请求不一致';
  }

  const signatureResponse = await fetch(url, {
    headers: { Range: 'bytes=0-63' },
    cache: 'no-store',
  });
  if (signatureResponse.status !== 206) return '无法验证上传文件内容';

  const signatureLength = Number(signatureResponse.headers.get('content-length'));
  if (!Number.isInteger(signatureLength) || signatureLength < 1 || signatureLength > 64) {
    return '上传文件签名响应无效';
  }

  const bytes = new Uint8Array(await signatureResponse.arrayBuffer());
  if (!hasAllowedFileSignature(mimeType, bytes)) {
    return '文件内容与声明类型不一致';
  }

  return null;
}

export async function POST(request: NextRequest) {
  try {
    const actor = await authenticateUploadActor(request);
    if (isUploadAuthError(actor)) return actor;

    const requestSizeError = validateRequestContentLength(
      request.headers.get('content-length'),
      MAX_UPLOAD_JSON_REQUEST_BYTES,
    );
    if (requestSizeError) {
      return NextResponse.json({ error: requestSizeError }, { status: 413 });
    }

    const body = await request.json();
    const purpose = parseUploadPurpose(body.purpose);
    if (!purpose) {
      return NextResponse.json(
        { error: 'purpose 必须是 avatar、guestbook 或 admin-content' },
        { status: 400 },
      );
    }

    const authorizationError = authorizeUploadPurpose(actor, purpose);
    if (authorizationError) return authorizationError;

    const { key, url, filename, mimeType, size, target, targetId, relation } = body;
    if (
      typeof key !== 'string' ||
      typeof url !== 'string' ||
      typeof filename !== 'string' ||
      !filename.trim()
    ) {
      return NextResponse.json(
        { error: 'key、url、filename、mimeType、size 为必填字段' },
        { status: 400 },
      );
    }

    const validationError = validateUploadFile(purpose, mimeType, size);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    if (!isPurposeUploadUrl(url, key, purpose, actor.id)) {
      return NextResponse.json({ error: 'key、url、purpose 与当前用户不一致' }, { status: 400 });
    }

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
      const record = await findRecord(modelName, targetId);
      if (!record) {
        return NextResponse.json(
          { error: `${target} 记录不存在（id: ${targetId}）` },
          { status: 404 },
        );
      }
    }

    const objectError = await verifyUploadedObject(url, mimeType, size);
    if (objectError) {
      return NextResponse.json({ error: objectError }, { status: 400 });
    }

    if (purpose === 'avatar') {
      return NextResponse.json({ success: true, purpose, key, url });
    }

    const media = await prisma.$transaction(async (tx) => {
      const existing = await tx.media.findFirst({ where: { url } });
      if (existing && existing.uploadedBy !== actor.id) {
        throw new Error('UPLOAD_OWNERSHIP_MISMATCH');
      }

      const created =
        existing ??
        (await tx.media.create({
          data: {
            type: getMediaType(mimeType),
            category: getMediaCategory(mimeType),
            mediaTag: purpose === 'guestbook' ? 'guestbook-upload' : body.mediaTag || undefined,
            url,
            filename,
            mimeType,
            size,
            uploadedBy: actor.id,
            thumbnailUrl: purpose === 'admin-content' ? body.thumbnailUrl || undefined : undefined,
            width:
              purpose === 'admin-content' && typeof body.width === 'number'
                ? body.width
                : undefined,
            height:
              purpose === 'admin-content' && typeof body.height === 'number'
                ? body.height
                : undefined,
            duration:
              purpose === 'admin-content' && typeof body.duration === 'number'
                ? body.duration
                : undefined,
            alt: purpose === 'admin-content' ? body.alt || undefined : undefined,
            caption: purpose === 'admin-content' ? body.caption || undefined : undefined,
          },
        }));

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

    return NextResponse.json({ success: true, purpose, key, url, media });
  } catch (error) {
    if (error instanceof Error && error.message === 'UPLOAD_OWNERSHIP_MISMATCH') {
      return NextResponse.json({ error: '上传对象已由其他用户确认' }, { status: 409 });
    }
    console.error('Upload confirm error:', error);
    return NextResponse.json({ error: '确认上传失败' }, { status: 500 });
  }
}
