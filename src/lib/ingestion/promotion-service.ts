import {
  IngestionActorType,
  IngestionAssetAuthorization,
  IngestionAssetStatus,
  IngestionAuditAction,
  MediaCategory,
  MediaType,
  Prisma,
} from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import {
  deleteFile,
  generateIngestionAssetKey,
  getPresignedIngestionUploadUrl,
  getPublicUrl,
  headFile,
} from '@/lib/r2';
import {
  IngestionConflictError,
  IngestionNotFoundError,
  IngestionValidationError,
} from './draft-service';
import {
  decidePromotionCleanup,
  executePromotionCleanup,
  findPromotionUploadProvenance,
  formatPromotionCommitFailure,
  type PromotionCleanupResult,
} from './promotion-compensation';
import { canEditDraft, type DraftStatus } from './state-machine';

const PROMOTION_LEASE_MS = 15 * 60 * 1000;
const MAX_PROMOTION_ATTEMPTS = 5;

export class PromotionCommitError extends Error {
  constructor(
    message: string,
    readonly cleanup: PromotionCleanupResult,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface PromotionCompletionInput {
  success: boolean;
  objectKey: string;
  leaseExpiresAt: string;
  error?: string;
}

function mediaType(type: string): MediaType {
  if (type === 'IMAGE') return MediaType.IMAGE;
  if (type === 'VIDEO') return MediaType.VIDEO;
  if (type === 'AUDIO') return MediaType.AUDIO;
  return MediaType.FILE;
}

function mediaCategory(type: string): MediaCategory | undefined {
  if (type === 'IMAGE') return MediaCategory.IMAGE;
  if (type === 'VIDEO') return MediaCategory.VIDEO;
  if (type === 'AUDIO') return MediaCategory.AUDIO;
  return undefined;
}

function isMissingObjectError(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const value = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    value.$metadata?.httpStatusCode === 404 ||
    value.name === 'NotFound' ||
    value.name === 'NoSuchKey' ||
    value.Code === 'NoSuchKey'
  );
}

function objectMatchesAsset(
  object: Awaited<ReturnType<typeof headFile>>,
  asset: { fileSize: number; mimeType: string; fileHash: string },
) {
  return (
    object.contentLength === asset.fileSize &&
    object.contentType === asset.mimeType &&
    object.sha256 === asset.fileHash.toLowerCase()
  );
}

export async function queueAssetPromotion(
  draftId: string,
  assetId: string,
  adminId: string,
  draftVersion: number,
) {
  if (!Number.isInteger(draftVersion) || draftVersion < 1) {
    throw new IngestionValidationError('Invalid draft version');
  }
  return prisma.$transaction(
    async (tx) => {
      const draft = await tx.ingestionDraft.findUnique({
        where: { id: draftId },
        select: { status: true, version: true },
      });
      if (!draft) throw new IngestionNotFoundError('Draft not found');
      if (draft.version !== draftVersion)
        throw new IngestionConflictError('Draft version conflict');
      if (!canEditDraft(draft.status as DraftStatus))
        throw new IngestionConflictError('Draft cannot queue asset promotion');

      const asset = await tx.ingestionAsset.findFirst({ where: { id: assetId, draftId } });
      if (!asset) throw new IngestionNotFoundError('Asset not found');
      if (asset.status === IngestionAssetStatus.PROMOTED && asset.promotedMediaId) {
        return { asset, draftVersion };
      }
      if (
        asset.status !== IngestionAssetStatus.APPROVED &&
        asset.status !== IngestionAssetStatus.PROMOTION_FAILED
      ) {
        throw new IngestionConflictError('Asset must be approved before promotion');
      }
      if (asset.authorization !== IngestionAssetAuthorization.ALLOWED) {
        throw new IngestionValidationError('Asset publication authorization is not confirmed');
      }
      if (!asset.localObjectKey || !asset.mimeType || !asset.fileSize || !asset.fileHash) {
        throw new IngestionValidationError(
          'Asset is missing local cache, MIME type, size, or SHA-256 metadata',
        );
      }
      if (asset.type === 'EMBED') {
        throw new IngestionValidationError('Embedded media does not use R2 promotion');
      }

      const objectKey = generateIngestionAssetKey(
        draftId,
        asset.id,
        asset.mimeType,
        asset.fileHash,
      );
      const updated = await tx.ingestionAsset.update({
        where: { id: asset.id },
        data: {
          status: IngestionAssetStatus.PROMOTING,
          promotionObjectKey: objectKey,
          promotionCredentialId: null,
          promotionRequestedAt: new Date(),
          promotionStartedAt: null,
          promotionLeaseExpiresAt: null,
          promotionCompletedAt: null,
          promotionError: null,
        },
      });
      const versionUpdate = await tx.ingestionDraft.updateMany({
        where: { id: draftId, version: draftVersion },
        data: { version: { increment: 1 } },
      });
      if (versionUpdate.count !== 1) throw new IngestionConflictError('Draft version conflict');
      await tx.ingestionAudit.create({
        data: {
          draftId,
          assetId,
          actorType: IngestionActorType.ADMIN,
          actorUserId: adminId,
          action: IngestionAuditAction.ASSET_REVIEWED,
          draftVersion: draftVersion + 1,
          metadata: { event: 'asset_promotion.requested', objectKey },
        },
      });
      return { asset: updated, draftVersion: draftVersion + 1 };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

async function claimPromotionAsset(credentialId: string, retryCount = 0) {
  const now = new Date();
  try {
    return await prisma.$transaction(
      async (tx) => {
        const candidate = await tx.ingestionAsset.findFirst({
          where: {
            status: IngestionAssetStatus.PROMOTING,
            localObjectKey: { not: null },
            promotionObjectKey: { not: null },
            promotionAttemptCount: { lt: MAX_PROMOTION_ATTEMPTS },
            OR: [{ promotionLeaseExpiresAt: null }, { promotionLeaseExpiresAt: { lte: now } }],
          },
          orderBy: [{ promotionRequestedAt: 'asc' }, { createdAt: 'asc' }],
        });
        if (!candidate) return null;
        const leaseExpiresAt = new Date(now.getTime() + PROMOTION_LEASE_MS);
        const claimed = await tx.ingestionAsset.updateMany({
          where: {
            id: candidate.id,
            status: IngestionAssetStatus.PROMOTING,
            OR: [{ promotionLeaseExpiresAt: null }, { promotionLeaseExpiresAt: { lte: now } }],
          },
          data: {
            promotionCredentialId: credentialId,
            promotionStartedAt: now,
            promotionLeaseExpiresAt: leaseExpiresAt,
            promotionAttemptCount: { increment: 1 },
            promotionError: null,
          },
        });
        if (claimed.count !== 1) throw new IngestionConflictError('Promotion claim conflict');
        return tx.ingestionAsset.findUniqueOrThrow({ where: { id: candidate.id } });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (
      retryCount < 2 &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2034'
    ) {
      return claimPromotionAsset(credentialId, retryCount + 1);
    }
    throw error;
  }
}

async function markPromotionFailed(
  assetId: string,
  draftId: string,
  credentialId: string,
  leaseExpiresAt: Date | null,
  message: string,
  event: string,
) {
  return prisma.$transaction(
    async (tx) => {
      const updated = await tx.ingestionAsset.updateMany({
        where: {
          id: assetId,
          status: IngestionAssetStatus.PROMOTING,
          promotionCredentialId: credentialId,
          promotionLeaseExpiresAt: leaseExpiresAt,
        },
        data: {
          status: IngestionAssetStatus.PROMOTION_FAILED,
          promotionError: message.slice(0, 2_000),
          promotionLeaseExpiresAt: null,
        },
      });
      if (updated.count !== 1) return null;
      const draft = await tx.ingestionDraft.update({
        where: { id: draftId },
        data: { version: { increment: 1 } },
        select: { version: true },
      });
      await tx.ingestionAudit.create({
        data: {
          draftId,
          assetId,
          actorType: IngestionActorType.AGENT,
          agentCredentialId: credentialId,
          action: IngestionAuditAction.ASSET_REVIEWED,
          draftVersion: draft.version,
          metadata: { event, error: message.slice(0, 2_000) },
        },
      });
      return draft.version;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

async function cleanupUploadedPromotionObject(
  assetId: string,
  credentialId: string,
  objectKey: string,
  leaseExpiresAt: string,
): Promise<PromotionCleanupResult> {
  try {
    const [currentAsset, mediaReference, uploadAudits] = await Promise.all([
      prisma.ingestionAsset.findUnique({
        where: { id: assetId },
        select: {
          status: true,
          promotionCredentialId: true,
          promotionObjectKey: true,
        },
      }),
      prisma.media.findFirst({
        where: { url: getPublicUrl(objectKey) },
        select: { id: true },
      }),
      prisma.ingestionAudit.findMany({
        where: {
          assetId,
          actorType: IngestionActorType.AGENT,
          agentCredentialId: credentialId,
          action: IngestionAuditAction.ASSET_REVIEWED,
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { metadata: true },
      }),
    ]);
    const objectExistedBeforeUpload = findPromotionUploadProvenance(
      uploadAudits.map((audit) => audit.metadata),
      objectKey,
      leaseExpiresAt,
    );
    return executePromotionCleanup(
      decidePromotionCleanup({
        commandStillOwned: Boolean(
          currentAsset?.status === IngestionAssetStatus.PROMOTION_FAILED &&
          currentAsset.promotionCredentialId === credentialId &&
          currentAsset.promotionObjectKey === objectKey,
        ),
        mediaReferenceExists: Boolean(mediaReference),
        objectExistedBeforeUpload,
      }),
      () => deleteFile(objectKey),
    );
  } catch (error) {
    return {
      attempted: false,
      deleted: false,
      reason: 'UPLOAD_PROVENANCE_UNKNOWN',
      error: `Safety check failed: ${error instanceof Error ? error.message : 'unknown error'}`,
    };
  }
}

export async function getNextPromotionCommand(credentialId: string) {
  const asset = await claimPromotionAsset(credentialId);
  if (!asset) return null;
  if (
    !asset.localObjectKey ||
    !asset.promotionObjectKey ||
    !asset.mimeType ||
    !asset.fileSize ||
    !asset.fileHash
  ) {
    throw new IngestionValidationError('Claimed asset metadata is incomplete');
  }
  try {
    let objectExistedBeforeUpload = false;
    try {
      const existingObject = await headFile(asset.promotionObjectKey);
      objectExistedBeforeUpload = true;
      if (
        !objectMatchesAsset(existingObject, {
          fileSize: asset.fileSize,
          mimeType: asset.mimeType,
          fileHash: asset.fileHash,
        })
      ) {
        throw new IngestionConflictError(
          'Promotion object key already exists with different metadata',
        );
      }
    } catch (error) {
      if (!isMissingObjectError(error)) throw error;
    }
    const upload = await getPresignedIngestionUploadUrl({
      key: asset.promotionObjectKey,
      mimeType: asset.mimeType,
      fileSize: asset.fileSize,
      sha256: asset.fileHash,
    });
    await prisma.ingestionAudit.create({
      data: {
        draftId: asset.draftId,
        assetId: asset.id,
        actorType: IngestionActorType.AGENT,
        agentCredentialId: credentialId,
        action: IngestionAuditAction.ASSET_REVIEWED,
        metadata: {
          event: 'asset_promotion.upload_authorized',
          objectKey: asset.promotionObjectKey,
          leaseExpiresAt: asset.promotionLeaseExpiresAt?.toISOString() || null,
          objectExistedBeforeUpload,
        },
      },
    });
    return {
      commandId: asset.id,
      type: 'PROMOTE_ASSET' as const,
      assetId: asset.id,
      draftId: asset.draftId,
      localCacheKey: asset.localObjectKey,
      objectKey: asset.promotionObjectKey,
      expected: {
        sha256: asset.fileHash,
        mimeType: asset.mimeType,
        fileSize: asset.fileSize,
      },
      upload,
      leaseExpiresAt: asset.promotionLeaseExpiresAt,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'R2 presign failed';
    await markPromotionFailed(
      asset.id,
      asset.draftId,
      credentialId,
      asset.promotionLeaseExpiresAt,
      message,
      'asset_promotion.presign_failed',
    );
    throw error;
  }
}

export async function completeAssetPromotion(
  assetId: string,
  credentialId: string,
  input: PromotionCompletionInput,
) {
  if (
    !input ||
    typeof input.success !== 'boolean' ||
    typeof input.objectKey !== 'string' ||
    typeof input.leaseExpiresAt !== 'string' ||
    !Number.isFinite(Date.parse(input.leaseExpiresAt))
  ) {
    throw new IngestionValidationError('Invalid promotion completion payload');
  }
  const asset = await prisma.ingestionAsset.findUnique({ where: { id: assetId } });
  if (!asset) throw new IngestionNotFoundError('Asset not found');
  if (asset.status === IngestionAssetStatus.PROMOTED && asset.promotedMediaId) {
    if (
      asset.promotionCredentialId !== credentialId ||
      asset.promotionObjectKey !== input.objectKey
    ) {
      throw new IngestionConflictError('Completed promotion is not owned by this credential');
    }
    return { assetId, mediaId: asset.promotedMediaId, idempotent: true };
  }
  if (
    asset.status !== IngestionAssetStatus.PROMOTING ||
    asset.promotionCredentialId !== credentialId ||
    asset.promotionObjectKey !== input.objectKey ||
    !asset.promotionLeaseExpiresAt ||
    asset.promotionLeaseExpiresAt.toISOString() !== input.leaseExpiresAt
  ) {
    throw new IngestionConflictError('Promotion command is not owned by this credential');
  }

  if (!input.success) {
    const errorMessage =
      typeof input.error === 'string' && input.error.trim()
        ? input.error.trim().slice(0, 2_000)
        : 'Worker reported promotion failure';
    const draftVersion = await markPromotionFailed(
      asset.id,
      asset.draftId,
      credentialId,
      asset.promotionLeaseExpiresAt,
      errorMessage,
      'asset_promotion.worker_failed',
    );
    if (draftVersion === null) {
      throw new IngestionConflictError('Promotion command lease changed before failure report');
    }
    return { assetId, mediaId: null, idempotent: false, draftVersion };
  }

  if (!asset.mimeType || !asset.fileSize || !asset.fileHash || !asset.promotionObjectKey) {
    throw new IngestionValidationError('Asset promotion metadata is incomplete');
  }
  if (asset.promotionLeaseExpiresAt <= new Date()) {
    const failedVersion = await markPromotionFailed(
      asset.id,
      asset.draftId,
      credentialId,
      asset.promotionLeaseExpiresAt,
      'Promotion command lease expired before completion',
      'asset_promotion.lease_expired',
    );
    if (failedVersion === null) {
      throw new IngestionConflictError('Promotion command lease changed before completion');
    }
    await cleanupUploadedPromotionObject(
      asset.id,
      credentialId,
      asset.promotionObjectKey,
      input.leaseExpiresAt,
    );
    throw new IngestionConflictError('Promotion command lease expired');
  }
  const object = await headFile(asset.promotionObjectKey);
  if (
    object.contentLength !== asset.fileSize ||
    object.contentType !== asset.mimeType ||
    object.sha256 !== asset.fileHash.toLowerCase()
  ) {
    const failedVersion = await markPromotionFailed(
      asset.id,
      asset.draftId,
      credentialId,
      asset.promotionLeaseExpiresAt,
      'Uploaded R2 object did not match approved asset metadata',
      'asset_promotion.verification_failed',
    );
    if (failedVersion === null) {
      throw new IngestionConflictError('Promotion command lease changed before verification');
    }
    await cleanupUploadedPromotionObject(
      asset.id,
      credentialId,
      asset.promotionObjectKey,
      input.leaseExpiresAt,
    );
    throw new IngestionValidationError('Uploaded R2 object does not match approved asset metadata');
  }

  try {
    return await prisma.$transaction(
      async (tx) => {
        const current = await tx.ingestionAsset.findUniqueOrThrow({ where: { id: asset.id } });
        if (current.status === IngestionAssetStatus.PROMOTED && current.promotedMediaId) {
          return { assetId, mediaId: current.promotedMediaId, idempotent: true };
        }
        if (
          current.status !== IngestionAssetStatus.PROMOTING ||
          current.promotionCredentialId !== credentialId ||
          current.promotionObjectKey !== input.objectKey ||
          !current.promotionLeaseExpiresAt ||
          current.promotionLeaseExpiresAt.toISOString() !== input.leaseExpiresAt
        ) {
          throw new IngestionConflictError('Promotion command changed before completion');
        }
        const media = await tx.media.create({
          data: {
            type: mediaType(current.type),
            category: mediaCategory(current.type),
            url: getPublicUrl(current.promotionObjectKey),
            filename: current.promotionObjectKey.split('/').at(-1),
            mimeType: current.mimeType,
            size: current.fileSize,
            width: current.width,
            height: current.height,
            duration: current.duration,
            alt: current.caption,
            caption: current.caption,
            uploadedBy: current.reviewedById,
          },
        });
        const completedAt = new Date();
        await tx.ingestionAsset.update({
          where: { id: current.id },
          data: {
            status: IngestionAssetStatus.PROMOTED,
            promotedMediaId: media.id,
            promotionCompletedAt: completedAt,
            promotionLeaseExpiresAt: null,
            promotionError: null,
          },
        });
        const draft = await tx.ingestionDraft.update({
          where: { id: current.draftId },
          data: { version: { increment: 1 } },
          select: { version: true },
        });
        await tx.ingestionAudit.create({
          data: {
            draftId: current.draftId,
            assetId: current.id,
            actorType: IngestionActorType.AGENT,
            agentCredentialId: credentialId,
            action: IngestionAuditAction.ASSET_PROMOTED,
            draftVersion: draft.version,
            metadata: {
              mediaId: media.id,
              objectKey: current.promotionObjectKey,
              etag: object.etag,
            },
          },
        });
        return { assetId, mediaId: media.id, idempotent: false, draftVersion: draft.version };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    const current = await prisma.ingestionAsset.findUnique({
      where: { id: asset.id },
      select: {
        status: true,
        promotedMediaId: true,
        promotionCredentialId: true,
        promotionObjectKey: true,
        promotionLeaseExpiresAt: true,
      },
    });
    if (current?.status === IngestionAssetStatus.PROMOTED && current.promotedMediaId) {
      return { assetId, mediaId: current.promotedMediaId, idempotent: true };
    }
    const commandStillOwned = Boolean(
      current &&
      current.status === IngestionAssetStatus.PROMOTING &&
      current.promotionCredentialId === credentialId &&
      current.promotionObjectKey === input.objectKey &&
      current.promotionLeaseExpiresAt?.toISOString() === input.leaseExpiresAt,
    );
    if (!commandStillOwned) throw error;
    const pendingFailureMessage = `${formatPromotionCommitFailure(error, {
      attempted: false,
      deleted: false,
      reason: 'UPLOAD_PROVENANCE_UNKNOWN',
      error: null,
    })}; R2_CLEANUP_PENDING`;
    let failedVersion: number | null;
    try {
      failedVersion = await markPromotionFailed(
        asset.id,
        asset.draftId,
        credentialId,
        asset.promotionLeaseExpiresAt,
        pendingFailureMessage,
        'asset_promotion.commit_failed',
      );
    } catch (fenceError) {
      const cleanup: PromotionCleanupResult = {
        attempted: false,
        deleted: false,
        reason: 'COMMAND_NO_LONGER_OWNED',
        error: `State fence failed: ${
          fenceError instanceof Error ? fenceError.message : 'unknown database error'
        }`,
      };
      throw new PromotionCommitError(formatPromotionCommitFailure(error, cleanup), cleanup, {
        cause: error,
      });
    }
    if (failedVersion === null) {
      const raced = await prisma.ingestionAsset
        .findUnique({
          where: { id: asset.id },
          select: { status: true, promotedMediaId: true },
        })
        .catch(() => null);
      if (raced?.status === IngestionAssetStatus.PROMOTED && raced.promotedMediaId) {
        return { assetId, mediaId: raced.promotedMediaId, idempotent: true };
      }
      throw error;
    }
    const cleanup = await cleanupUploadedPromotionObject(
      asset.id,
      credentialId,
      input.objectKey,
      input.leaseExpiresAt,
    );
    const failureMessage = formatPromotionCommitFailure(error, cleanup);
    await prisma.ingestionAsset
      .updateMany({
        where: {
          id: asset.id,
          status: IngestionAssetStatus.PROMOTION_FAILED,
          promotionCredentialId: credentialId,
          promotionObjectKey: input.objectKey,
        },
        data: { promotionError: failureMessage.slice(0, 2_000) },
      })
      .catch((recordError) => {
        console.error('Failed to record final promotion cleanup result:', recordError);
      });
    throw new PromotionCommitError(failureMessage, cleanup, { cause: error });
  }
}
