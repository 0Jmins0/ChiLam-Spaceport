import {
  IngestionActorType,
  IngestionAssetAcquisitionStatus,
  IngestionAssetAuthorization,
  IngestionAssetStatus,
  IngestionAssetType,
  IngestionAuditAction,
  Prisma,
} from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import {
  IngestionConflictError,
  IngestionNotFoundError,
  IngestionValidationError,
} from './draft-service';
import { canEditDraft, type DraftStatus } from './state-machine';
import {
  ACQUISITION_ALLOWED_MIME_TYPES,
  ACQUISITION_MAX_BYTES,
  AcquisitionPayloadError,
  acquisitionResultMatches,
  parseAcquisitionCompletion,
} from './acquisition-validation';

const ACQUISITION_LEASE_MS = 15 * 60 * 1000;
const MAX_ACQUISITION_ATTEMPTS = 5;

function hasCompleteLocalCache(asset: {
  localObjectKey: string | null;
  fileHash: string | null;
  mimeType: string | null;
  fileSize: number | null;
  width: number | null;
  height: number | null;
}) {
  return Boolean(
    asset.localObjectKey &&
    asset.fileHash &&
    asset.mimeType &&
    asset.fileSize &&
    asset.width &&
    asset.height,
  );
}

export async function queueAssetAcquisition(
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
      if (draft.version !== draftVersion) {
        throw new IngestionConflictError('Draft version conflict');
      }
      if (!canEditDraft(draft.status as DraftStatus)) {
        throw new IngestionConflictError('Draft cannot queue asset acquisition');
      }

      const asset = await tx.ingestionAsset.findFirst({ where: { id: assetId, draftId } });
      if (!asset) throw new IngestionNotFoundError('Asset not found');
      if (asset.status !== IngestionAssetStatus.APPROVED) {
        throw new IngestionConflictError('Asset must be approved before acquisition');
      }
      if (asset.authorization !== IngestionAssetAuthorization.ALLOWED) {
        throw new IngestionValidationError('Asset download authorization is not confirmed');
      }
      if (asset.type !== IngestionAssetType.IMAGE) {
        throw new IngestionValidationError('Only image assets can be acquired and analyzed');
      }
      if (hasCompleteLocalCache(asset)) {
        return { asset, draftVersion, idempotent: true };
      }
      if (
        asset.acquisitionStatus === IngestionAssetAcquisitionStatus.QUEUED ||
        asset.acquisitionStatus === IngestionAssetAcquisitionStatus.ACQUIRING
      ) {
        return { asset, draftVersion, idempotent: true };
      }

      const updated = await tx.ingestionAsset.update({
        where: { id: asset.id },
        data: {
          acquisitionStatus: IngestionAssetAcquisitionStatus.QUEUED,
          acquisitionCredentialId: null,
          acquisitionRequestedAt: new Date(),
          acquisitionStartedAt: null,
          acquisitionLeaseExpiresAt: null,
          acquisitionCompletedAt: null,
          acquisitionAttemptCount:
            asset.acquisitionStatus === IngestionAssetAcquisitionStatus.FAILED
              ? 0
              : asset.acquisitionAttemptCount,
          acquisitionError: null,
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
          metadata: { event: 'asset_acquisition.requested' },
        },
      });
      return { asset: updated, draftVersion: draftVersion + 1, idempotent: false };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

async function failExhaustedAcquisition(now: Date) {
  const exhausted = await prisma.ingestionAsset.findFirst({
    where: {
      acquisitionStatus: IngestionAssetAcquisitionStatus.ACQUIRING,
      acquisitionAttemptCount: { gte: MAX_ACQUISITION_ATTEMPTS },
      acquisitionLeaseExpiresAt: { lte: now },
    },
    orderBy: { acquisitionLeaseExpiresAt: 'asc' },
    select: { id: true, draftId: true, acquisitionLeaseExpiresAt: true },
  });
  if (!exhausted) return false;
  return prisma.$transaction(
    async (tx) => {
      const updated = await tx.ingestionAsset.updateMany({
        where: {
          id: exhausted.id,
          acquisitionStatus: IngestionAssetAcquisitionStatus.ACQUIRING,
          acquisitionAttemptCount: { gte: MAX_ACQUISITION_ATTEMPTS },
          acquisitionLeaseExpiresAt: exhausted.acquisitionLeaseExpiresAt,
        },
        data: {
          acquisitionStatus: IngestionAssetAcquisitionStatus.FAILED,
          acquisitionCompletedAt: now,
          acquisitionError: 'Asset acquisition exceeded the maximum retry count',
        },
      });
      if (updated.count !== 1) return false;
      const draft = await tx.ingestionDraft.update({
        where: { id: exhausted.draftId },
        data: { version: { increment: 1 } },
        select: { version: true },
      });
      await tx.ingestionAudit.create({
        data: {
          draftId: exhausted.draftId,
          assetId: exhausted.id,
          actorType: IngestionActorType.SYSTEM,
          action: IngestionAuditAction.ASSET_REVIEWED,
          draftVersion: draft.version,
          metadata: { event: 'asset_acquisition.attempts_exhausted' },
        },
      });
      return true;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

async function claimAcquisitionAsset(credentialId: string, retryCount = 0) {
  const now = new Date();
  try {
    return await prisma.$transaction(
      async (tx) => {
        const candidate = await tx.ingestionAsset.findFirst({
          where: {
            status: IngestionAssetStatus.APPROVED,
            authorization: IngestionAssetAuthorization.ALLOWED,
            type: IngestionAssetType.IMAGE,
            localObjectKey: null,
            acquisitionAttemptCount: { lt: MAX_ACQUISITION_ATTEMPTS },
            OR: [
              { acquisitionStatus: IngestionAssetAcquisitionStatus.QUEUED },
              {
                acquisitionStatus: IngestionAssetAcquisitionStatus.ACQUIRING,
                acquisitionLeaseExpiresAt: { lte: now },
              },
            ],
          },
          include: { draft: { select: { originalUrl: true } } },
          orderBy: [{ acquisitionRequestedAt: 'asc' }, { createdAt: 'asc' }],
        });
        if (!candidate) return null;
        const leaseExpiresAt = new Date(now.getTime() + ACQUISITION_LEASE_MS);
        const claimed = await tx.ingestionAsset.updateMany({
          where: {
            id: candidate.id,
            acquisitionAttemptCount: { lt: MAX_ACQUISITION_ATTEMPTS },
            OR: [
              { acquisitionStatus: IngestionAssetAcquisitionStatus.QUEUED },
              {
                acquisitionStatus: IngestionAssetAcquisitionStatus.ACQUIRING,
                acquisitionLeaseExpiresAt: { lte: now },
              },
            ],
          },
          data: {
            acquisitionStatus: IngestionAssetAcquisitionStatus.ACQUIRING,
            acquisitionCredentialId: credentialId,
            acquisitionStartedAt: now,
            acquisitionLeaseExpiresAt: leaseExpiresAt,
            acquisitionAttemptCount: { increment: 1 },
            acquisitionError: null,
          },
        });
        if (claimed.count !== 1) throw new IngestionConflictError('Acquisition claim conflict');
        return {
          ...candidate,
          acquisitionCredentialId: credentialId,
          acquisitionStartedAt: now,
          acquisitionLeaseExpiresAt: leaseExpiresAt,
          acquisitionAttemptCount: candidate.acquisitionAttemptCount + 1,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (
      retryCount < 2 &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2034'
    ) {
      return claimAcquisitionAsset(credentialId, retryCount + 1);
    }
    throw error;
  }
}

export async function getNextAcquisitionCommand(credentialId: string) {
  for (let cleanupCount = 0; cleanupCount < 10; cleanupCount += 1) {
    const asset = await claimAcquisitionAsset(credentialId);
    if (asset) {
      return {
        commandId: asset.id,
        type: 'ACQUIRE_ASSET' as const,
        assetId: asset.id,
        draftId: asset.draftId,
        sourceUrl: asset.originalUrl,
        originalPageUrl: asset.draft.originalUrl ?? asset.originalUrl,
        expected: {
          maxBytes: ACQUISITION_MAX_BYTES,
          allowedMimeTypes: [...ACQUISITION_ALLOWED_MIME_TYPES],
        },
        leaseExpiresAt: asset.acquisitionLeaseExpiresAt,
      };
    }
    if (!(await failExhaustedAcquisition(new Date()))) return null;
  }
  return null;
}

async function markAcquisitionFailed(
  assetId: string,
  draftId: string,
  credentialId: string,
  leaseExpiresAt: Date,
  message: string,
) {
  return prisma.$transaction(
    async (tx) => {
      const completedAt = new Date();
      const updated = await tx.ingestionAsset.updateMany({
        where: {
          id: assetId,
          acquisitionStatus: IngestionAssetAcquisitionStatus.ACQUIRING,
          acquisitionCredentialId: credentialId,
          acquisitionLeaseExpiresAt: leaseExpiresAt,
        },
        data: {
          acquisitionStatus: IngestionAssetAcquisitionStatus.FAILED,
          acquisitionCompletedAt: completedAt,
          acquisitionError: message.slice(0, 2_000),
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
          metadata: { event: 'asset_acquisition.failed', error: message.slice(0, 2_000) },
        },
      });
      return draft.version;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function completeAssetAcquisition(
  assetId: string,
  credentialId: string,
  rawInput: unknown,
) {
  let input;
  try {
    input = parseAcquisitionCompletion(rawInput);
  } catch (error) {
    if (error instanceof AcquisitionPayloadError) {
      throw new IngestionValidationError(error.message);
    }
    throw error;
  }

  const asset = await prisma.ingestionAsset.findUnique({ where: { id: assetId } });
  if (!asset) throw new IngestionNotFoundError('Asset not found');
  const leaseMatches = asset.acquisitionLeaseExpiresAt?.toISOString() === input.leaseExpiresAt;
  if (
    asset.acquisitionStatus === IngestionAssetAcquisitionStatus.READY ||
    asset.acquisitionStatus === IngestionAssetAcquisitionStatus.FAILED
  ) {
    if (asset.acquisitionCredentialId !== credentialId || !leaseMatches) {
      throw new IngestionConflictError('Completed acquisition is not owned by this credential');
    }
    if (!acquisitionResultMatches(asset.acquisitionStatus, input.success)) {
      throw new IngestionConflictError(
        'Completed acquisition payload does not match stored result',
      );
    }
    return {
      assetId,
      status: asset.acquisitionStatus,
      draftVersion: null,
      idempotent: true,
    };
  }
  if (
    asset.acquisitionStatus !== IngestionAssetAcquisitionStatus.ACQUIRING ||
    asset.acquisitionCredentialId !== credentialId ||
    !asset.acquisitionLeaseExpiresAt ||
    !leaseMatches
  ) {
    throw new IngestionConflictError('Acquisition command is not owned by this credential');
  }

  if (!input.success) {
    const draftVersion = await markAcquisitionFailed(
      asset.id,
      asset.draftId,
      credentialId,
      asset.acquisitionLeaseExpiresAt,
      input.error,
    );
    if (draftVersion === null) {
      throw new IngestionConflictError('Acquisition command lease changed before failure report');
    }
    return {
      assetId,
      status: IngestionAssetAcquisitionStatus.FAILED,
      draftVersion,
      idempotent: false,
    };
  }
  if (asset.acquisitionLeaseExpiresAt <= new Date()) {
    const draftVersion = await markAcquisitionFailed(
      asset.id,
      asset.draftId,
      credentialId,
      asset.acquisitionLeaseExpiresAt,
      'Asset acquisition lease expired before completion',
    );
    if (draftVersion === null) {
      throw new IngestionConflictError('Acquisition command lease changed before completion');
    }
    throw new IngestionConflictError('Acquisition command lease expired');
  }

  return prisma.$transaction(
    async (tx) => {
      const current = await tx.ingestionAsset.findUniqueOrThrow({ where: { id: asset.id } });
      if (
        current.acquisitionStatus !== IngestionAssetAcquisitionStatus.ACQUIRING ||
        current.acquisitionCredentialId !== credentialId ||
        current.status !== IngestionAssetStatus.APPROVED ||
        current.authorization !== IngestionAssetAuthorization.ALLOWED ||
        current.type !== IngestionAssetType.IMAGE ||
        !current.acquisitionLeaseExpiresAt ||
        current.acquisitionLeaseExpiresAt?.toISOString() !== input.leaseExpiresAt ||
        current.acquisitionLeaseExpiresAt <= new Date()
      ) {
        throw new IngestionConflictError('Acquisition command changed before completion');
      }
      const completedAt = new Date();
      const updated = await tx.ingestionAsset.update({
        where: { id: current.id },
        data: {
          localObjectKey: input.localCacheKey,
          fileHash: input.sha256,
          mimeType: input.mimeType,
          fileSize: input.fileSize,
          width: input.width,
          height: input.height,
          aiCategory: input.ai.category,
          aiIsRelevant: input.ai.isRelevant,
          aiConfidence: input.ai.confidence,
          aiNotes: input.ai.notes,
          aiModel: input.ai.model,
          aiProcessedAt: new Date(input.ai.processedAt),
          acquisitionStatus: IngestionAssetAcquisitionStatus.READY,
          acquisitionCompletedAt: completedAt,
          acquisitionError: null,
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
          action: IngestionAuditAction.AI_PROCESSED,
          draftVersion: draft.version,
          metadata: {
            event: 'asset_acquisition.completed',
            mimeType: input.mimeType,
            fileSize: input.fileSize,
            aiCategory: input.ai.category,
            aiModel: input.ai.model,
          },
        },
      });
      return {
        asset: updated,
        assetId: current.id,
        status: IngestionAssetAcquisitionStatus.READY,
        draftVersion: draft.version,
        idempotent: false,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}
