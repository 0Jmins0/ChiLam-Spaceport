import { ALLOWED_TYPES, getPublicUrl, getSizeCategory, SIZE_LIMITS } from '@/lib/r2';

export const UPLOAD_PURPOSES = ['avatar', 'guestbook', 'admin-content'] as const;

export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

const USER_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;

const PURPOSE_POLICIES: Record<
  UploadPurpose,
  { allowedTypes: readonly string[]; maxSize: (mimeType: string) => number }
> = {
  avatar: {
    allowedTypes: USER_IMAGE_TYPES,
    maxSize: () => 2 * 1024 * 1024,
  },
  guestbook: {
    allowedTypes: USER_IMAGE_TYPES,
    maxSize: () => 10 * 1024 * 1024,
  },
  'admin-content': {
    allowedTypes: ALLOWED_TYPES,
    maxSize: (mimeType) => SIZE_LIMITS[getSizeCategory(mimeType)],
  },
};

export function parseUploadPurpose(value: unknown): UploadPurpose | null {
  return typeof value === 'string' && UPLOAD_PURPOSES.includes(value as UploadPurpose)
    ? (value as UploadPurpose)
    : null;
}

export function validateUploadFile(
  purpose: UploadPurpose,
  mimeType: unknown,
  size: unknown,
): string | null {
  if (typeof mimeType !== 'string' || !PURPOSE_POLICIES[purpose].allowedTypes.includes(mimeType)) {
    return `用途 ${purpose} 不支持该文件类型`;
  }

  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) {
    return '文件大小无效';
  }

  const maxSize = PURPOSE_POLICIES[purpose].maxSize(mimeType);
  if (!maxSize || size > maxSize) {
    return `文件大小超出限制（最大 ${Math.round(maxSize / 1024 / 1024)}MB）`;
  }

  return null;
}

function sanitizeFilename(filename: string): string {
  const cleaned = filename
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/-+/g, '-');
  return cleaned || 'file';
}

export function createPurposeUploadKey(
  purpose: UploadPurpose,
  actorId: string,
  filename: string,
): string {
  const timestamp = Date.now();
  const random = crypto.randomUUID().slice(0, 8);
  return `uploads/${purpose}/${sanitizeFilename(actorId)}/${timestamp}-${random}-${sanitizeFilename(filename)}`;
}

export function isPurposeUploadKey(
  key: string,
  purpose: UploadPurpose,
  actorId: string,
): boolean {
  const prefix = `uploads/${purpose}/${sanitizeFilename(actorId)}/`;
  return key.startsWith(prefix) && !key.includes('..') && !key.includes('\\');
}

export function isPurposeUploadUrl(
  url: string,
  key: string,
  purpose: UploadPurpose,
  actorId: string,
): boolean {
  return isPurposeUploadKey(key, purpose, actorId) && url === getPublicUrl(key);
}

export function hasImageSignature(mimeType: string, bytes: Uint8Array): boolean {
  if (mimeType === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }

  if (mimeType === 'image/png') {
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return signature.every((value, index) => bytes[index] === value);
  }

  if (mimeType === 'image/gif') {
    const header = new TextDecoder().decode(bytes.slice(0, 6));
    return header === 'GIF87a' || header === 'GIF89a';
  }

  if (mimeType === 'image/webp') {
    const riff = new TextDecoder().decode(bytes.slice(0, 4));
    const webp = new TextDecoder().decode(bytes.slice(8, 12));
    return riff === 'RIFF' && webp === 'WEBP';
  }

  return false;
}
