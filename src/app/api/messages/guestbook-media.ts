import type { Prisma } from '@/generated/prisma/client';

const GUESTBOOK_MEDIA_TAG = 'guestbook-upload';

export class GuestbookMediaError extends Error {
  constructor(
    message: string,
    readonly code: 'INVALID_IMAGE' | 'IMAGE_FORBIDDEN' | 'IMAGE_ALREADY_BOUND',
    readonly status: 400 | 403 | 409,
  ) {
    super(message);
    this.name = 'GuestbookMediaError';
  }
}

export function parseGuestbookImageId(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;

  if (typeof value !== 'string' || !value.trim()) {
    throw new GuestbookMediaError('图片信息无效', 'INVALID_IMAGE', 400);
  }

  return value.trim();
}

export async function assertGuestbookMediaAvailable(
  tx: Prisma.TransactionClient,
  imageId: string,
  userId: string,
) {
  const media = await tx.media.findUnique({
    where: { id: imageId },
    select: {
      uploadedBy: true,
      mediaTag: true,
      guestbooks: { select: { id: true }, take: 1 },
      comments: { select: { id: true }, take: 1 },
    },
  });

  if (!media || media.uploadedBy !== userId || media.mediaTag !== GUESTBOOK_MEDIA_TAG) {
    throw new GuestbookMediaError('无权使用此图片', 'IMAGE_FORBIDDEN', 403);
  }

  if (media.guestbooks.length > 0 || media.comments.length > 0) {
    throw new GuestbookMediaError('此图片已被使用，请重新上传', 'IMAGE_ALREADY_BOUND', 409);
  }
}

export function isTransactionConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2034';
}
