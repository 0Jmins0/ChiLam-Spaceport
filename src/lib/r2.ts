import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  CopyObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

function getEnv(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`环境变量 ${key} 未配置`);
  return value;
}

function getBucketName(): string {
  return getEnv('R2_BUCKET_NAME');
}

function getPrivateBucketName(): string {
  return getEnv('R2_PRIVATE_BUCKET_NAME');
}

function getR2Client() {
  return new S3Client({
    region: 'auto',
    endpoint: `https://${getEnv('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: {
      accessKeyId: getEnv('R2_ACCESS_KEY_ID'),
      secretAccessKey: getEnv('R2_SECRET_ACCESS_KEY'),
    },
  });
}

// 允许的文件类型
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
const ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];
const ALLOWED_AUDIO_TYPES = ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/aac'];
const ALLOWED_FILE_TYPES = ['application/pdf'];

export const ALLOWED_TYPES = [
  ...ALLOWED_IMAGE_TYPES,
  ...ALLOWED_VIDEO_TYPES,
  ...ALLOWED_AUDIO_TYPES,
  ...ALLOWED_FILE_TYPES,
];

// 文件大小限制（字节）
export const SIZE_LIMITS: Record<string, number> = {
  image: 10 * 1024 * 1024, // 10MB
  video: 512 * 1024 * 1024, // 512MB
  audio: 50 * 1024 * 1024, // 50MB
  file: 20 * 1024 * 1024, // 20MB
};

// 根据 MIME 类型判断文件夹
export function getFolderFromMimeType(mimeType: string): string {
  if (ALLOWED_IMAGE_TYPES.includes(mimeType)) return 'images';
  if (ALLOWED_VIDEO_TYPES.includes(mimeType)) return 'videos';
  if (ALLOWED_AUDIO_TYPES.includes(mimeType)) return 'audio';
  return 'files';
}

// 根据 MIME 类型获取大小限制类别
export function getSizeCategory(mimeType: string): string {
  if (ALLOWED_IMAGE_TYPES.includes(mimeType)) return 'image';
  if (ALLOWED_VIDEO_TYPES.includes(mimeType)) return 'video';
  if (ALLOWED_AUDIO_TYPES.includes(mimeType)) return 'audio';
  return 'file';
}

// 生成唯一文件名
function generateUniqueKey(folder: string, originalFilename: string): string {
  const ext = originalFilename.split('.').pop() || '';
  const timestamp = Date.now();
  const random = Math.random().toString(36).substring(2, 8);
  return `${folder}/${timestamp}-${random}.${ext}`;
}

function sanitizeFilename(filename: string): string {
  const fallback = 'file';
  const cleaned = filename
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}._-]/gu, '')
    .replace(/-+/g, '-');
  return cleaned || fallback;
}

export function getPublicUrl(key: string): string {
  return `${getEnv('R2_PUBLIC_URL')}/${key}`;
}

export function getKeyFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;

  try {
    return new URL(url).pathname.slice(1) || null;
  } catch {
    const publicUrl = process.env.R2_PUBLIC_URL;
    if (publicUrl && url.startsWith(`${publicUrl}/`)) {
      return url.slice(publicUrl.length + 1);
    }
    return null;
  }
}

export function generateFinalKey(
  mimeType: string,
  originalFilename: string,
  context?: string,
): string {
  const folder = getFolderFromMimeType(mimeType);
  const safeName = sanitizeFilename(originalFilename);
  const ext = safeName.includes('.') ? safeName.split('.').pop() : '';
  const base = safeName.replace(/\.[^.]+$/, '') || 'media';
  const timestamp = Date.now();
  const random = Math.random().toString(36).substring(2, 8);
  const prefix = context ? `${sanitizeFilename(context)}-` : '';
  return `${folder}/${timestamp}-${prefix}${base}-${random}${ext ? `.${ext}` : ''}`;
}

function extensionForMimeType(mimeType: string): string {
  const extensions: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
    'audio/ogg': 'ogg',
    'audio/aac': 'aac',
    'application/pdf': 'pdf',
  };
  const extension = extensions[mimeType];
  if (!extension) throw new Error(`Unsupported ingestion asset MIME type: ${mimeType}`);
  return extension;
}

export function generateIngestionAssetKey(
  draftId: string,
  assetId: string,
  mimeType: string,
  sha256: string,
): string {
  const folder = getFolderFromMimeType(mimeType);
  const digest = sha256.toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid ingestion asset SHA-256');
  return `${folder}/ingestion/${sanitizeFilename(draftId)}/${sanitizeFilename(assetId)}-${digest.slice(0, 16)}.${extensionForMimeType(mimeType)}`;
}

export function generateTempKey(
  sessionId: string,
  uploadId: string,
  originalFilename: string,
): string {
  return `temp/admin-edits/${sanitizeFilename(sessionId)}/${sanitizeFilename(uploadId)}-${sanitizeFilename(
    originalFilename,
  )}`;
}

export function isAdminEditTempKey(key: string, sessionId: string): boolean {
  return key.startsWith(`temp/admin-edits/${sanitizeFilename(sessionId)}/`);
}

// 上传文件到 R2
export async function uploadFile(
  fileBuffer: Buffer,
  originalFilename: string,
  mimeType: string,
): Promise<{ key: string; url: string }> {
  const folder = getFolderFromMimeType(mimeType);
  const key = generateUniqueKey(folder, originalFilename);

  await getR2Client().send(
    new PutObjectCommand({
      Bucket: getEnv('R2_BUCKET_NAME'),
      Key: key,
      Body: fileBuffer,
      ContentType: mimeType,
    }),
  );

  return {
    key,
    url: `${getEnv('R2_PUBLIC_URL')}/${key}`,
  };
}

// 删除文件
export async function deleteFile(key: string): Promise<void> {
  await getR2Client().send(
    new DeleteObjectCommand({
      Bucket: getEnv('R2_BUCKET_NAME'),
      Key: key,
    }),
  );
}

export async function deleteFiles(keys: Array<string | null | undefined>): Promise<void> {
  await Promise.all(
    keys.filter((key): key is string => Boolean(key)).map((key) => deleteFile(key)),
  );
}

export async function deletePrivateFile(key: string): Promise<void> {
  await getR2Client().send(
    new DeleteObjectCommand({
      Bucket: getPrivateBucketName(),
      Key: key,
    }),
  );
}

export async function deletePrivateFiles(keys: Array<string | null | undefined>): Promise<void> {
  await Promise.all(
    keys.filter((key): key is string => Boolean(key)).map((key) => deletePrivateFile(key)),
  );
}

export interface StaleAdminEditTempObject {
  key: string;
  lastModified: string;
  size: number;
}

export async function listStaleAdminEditTempObjects(input: {
  before: Date;
  limit?: number;
  maxScanned?: number;
}): Promise<{
  objects: StaleAdminEditTempObject[];
  scanned: number;
  scanLimitReached: boolean;
}> {
  if (!Number.isFinite(input.before.getTime())) throw new Error('Invalid stale-object cutoff');
  const limit = Math.min(500, Math.max(1, Math.trunc(input.limit ?? 100)));
  const maxScanned = Math.min(10_000, Math.max(limit, Math.trunc(input.maxScanned ?? 5_000)));
  const objects: StaleAdminEditTempObject[] = [];
  let scanned = 0;
  let continuationToken: string | undefined;
  let scanLimitReached = false;

  do {
    const remaining = maxScanned - scanned;
    if (remaining <= 0) {
      scanLimitReached = true;
      break;
    }
    const result = await getR2Client().send(
      new ListObjectsV2Command({
        Bucket: getPrivateBucketName(),
        Prefix: 'temp/admin-edits/',
        MaxKeys: Math.min(1_000, remaining),
        ContinuationToken: continuationToken,
      }),
    );
    const page = result.Contents ?? [];
    scanned += page.length;
    for (const object of page) {
      if (
        typeof object.Key !== 'string' ||
        !object.Key.startsWith('temp/admin-edits/') ||
        !object.LastModified ||
        object.LastModified >= input.before
      ) {
        continue;
      }
      objects.push({
        key: object.Key,
        lastModified: object.LastModified.toISOString(),
        size: typeof object.Size === 'number' ? object.Size : 0,
      });
      if (objects.length === limit) break;
    }
    if (objects.length === limit || !result.IsTruncated || !result.NextContinuationToken) break;
    continuationToken = result.NextContinuationToken;
  } while (true);

  return { objects, scanned, scanLimitReached };
}

export async function copyFile(
  sourceKey: string,
  targetKey: string,
): Promise<{ key: string; url: string }> {
  await getR2Client().send(
    new CopyObjectCommand({
      Bucket: getBucketName(),
      CopySource: encodeURI(`/${getBucketName()}/${sourceKey}`),
      Key: targetKey,
    }),
  );

  return {
    key: targetKey,
    url: getPublicUrl(targetKey),
  };
}

export async function copyPrivateFileToPublic(
  sourceKey: string,
  targetKey: string,
): Promise<{ key: string; url: string }> {
  await getR2Client().send(
    new CopyObjectCommand({
      Bucket: getBucketName(),
      CopySource: encodeURI(`/${getPrivateBucketName()}/${sourceKey}`),
      Key: targetKey,
    }),
  );

  return {
    key: targetKey,
    url: getPublicUrl(targetKey),
  };
}

export async function getPresignedAdminEditUploadUrl(
  sessionId: string,
  uploadId: string,
  originalFilename: string,
  mimeType: string,
): Promise<{ key: string; uploadUrl: string; publicUrl: string }> {
  const key = generateTempKey(sessionId, uploadId, originalFilename);

  const command = new PutObjectCommand({
    Bucket: getPrivateBucketName(),
    Key: key,
    ContentType: mimeType,
  });

  const previewCommand = new GetObjectCommand({
    Bucket: getPrivateBucketName(),
    Key: key,
  });

  const uploadUrl = await getSignedUrl(getR2Client(), command, { expiresIn: 3600 });

  return {
    key,
    uploadUrl,
    // Kept as publicUrl for the current client contract; this is a short-lived
    // signed URL for a private object, not a public bucket URL.
    publicUrl: await getSignedUrl(getR2Client(), previewCommand, { expiresIn: 900 }),
  };
}

// 生成预签名上传 URL（前端直传用）
export async function getPresignedUploadUrl(
  originalFilename: string,
  mimeType: string,
): Promise<{ key: string; uploadUrl: string; publicUrl: string }> {
  const folder = getFolderFromMimeType(mimeType);
  const key = generateUniqueKey(folder, originalFilename);

  const command = new PutObjectCommand({
    Bucket: getEnv('R2_BUCKET_NAME'),
    Key: key,
    ContentType: mimeType,
  });

  const uploadUrl = await getSignedUrl(getR2Client(), command, { expiresIn: 3600 });

  return {
    key,
    uploadUrl,
    publicUrl: `${getEnv('R2_PUBLIC_URL')}/${key}`,
  };
}

export async function getPresignedUploadUrlForKey(
  key: string,
  mimeType: string,
): Promise<{ key: string; uploadUrl: string; publicUrl: string }> {
  const command = new PutObjectCommand({
    Bucket: getEnv('R2_BUCKET_NAME'),
    Key: key,
    ContentType: mimeType,
  });

  return {
    key,
    uploadUrl: await getSignedUrl(getR2Client(), command, { expiresIn: 3600 }),
    publicUrl: getPublicUrl(key),
  };
}

export async function getPresignedIngestionUploadUrl(input: {
  key: string;
  mimeType: string;
  fileSize: number;
  sha256: string;
  expiresIn?: number;
}): Promise<{
  key: string;
  uploadUrl: string;
  requiredHeaders: Record<string, string>;
}> {
  const metadata = { sha256: input.sha256.toLowerCase() };
  const command = new PutObjectCommand({
    Bucket: getBucketName(),
    Key: input.key,
    ContentType: input.mimeType,
    ContentLength: input.fileSize,
    Metadata: metadata,
  });
  return {
    key: input.key,
    uploadUrl: await getSignedUrl(getR2Client(), command, {
      expiresIn: input.expiresIn ?? 900,
    }),
    requiredHeaders: {
      'content-type': input.mimeType,
      'content-length': String(input.fileSize),
      'x-amz-meta-sha256': metadata.sha256,
    },
  };
}

export async function headFile(key: string): Promise<{
  contentLength: number | null;
  contentType: string | null;
  sha256: string | null;
  etag: string | null;
}> {
  const result = await getR2Client().send(
    new HeadObjectCommand({ Bucket: getBucketName(), Key: key }),
  );
  return {
    contentLength: typeof result.ContentLength === 'number' ? result.ContentLength : null,
    contentType: result.ContentType || null,
    sha256: result.Metadata?.sha256?.toLowerCase() || null,
    etag: result.ETag?.replaceAll('"', '') || null,
  };
}
