import {
  IngestionActorType,
  IngestionAssetAcquisitionStatus,
  IngestionAssetAuthorization,
  IngestionAssetStatus,
  IngestionAuditAction,
  Prisma,
} from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { canEditDraft, type DraftStatus } from './state-machine';
import {
  IngestionConflictError,
  IngestionNotFoundError,
  IngestionValidationError,
} from './draft-service';

export interface AssetReviewInput {
  draftVersion: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  authorization: IngestionAssetAuthorization;
  sourceName?: string | null;
  author?: string | null;
  copyrightNotice?: string | null;
  authorizationNote?: string | null;
  caption?: string | null;
  isCover?: boolean;
  sortOrder?: number;
  rejectionReason?: string | null;
}

function optionalText(value: unknown, max: number) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new IngestionValidationError('Invalid text value');
  const trimmed = value.trim();
  if (trimmed.length > max) throw new IngestionValidationError('Text exceeds length limit');
  return trimmed || null;
}

export async function reviewIngestionAsset(
  draftId: string,
  assetId: string,
  adminId: string,
  input: AssetReviewInput,
) {
  if (!Number.isInteger(input.draftVersion) || input.draftVersion < 1) {
    throw new IngestionValidationError('Invalid draft version');
  }
  if (!['PENDING', 'APPROVED', 'REJECTED'].includes(input.status)) {
    throw new IngestionValidationError('Invalid asset status');
  }
  if (!Object.values(IngestionAssetAuthorization).includes(input.authorization)) {
    throw new IngestionValidationError('Invalid authorization status');
  }
  const sourceName = optionalText(input.sourceName, 200);
  const author = optionalText(input.author, 200);
  const copyrightNotice = optionalText(input.copyrightNotice, 2_000);
  const authorizationNote = optionalText(input.authorizationNote, 2_000);
  const caption = optionalText(input.caption, 2_000);
  const rejectionReason = optionalText(input.rejectionReason, 2_000);
  if (input.status === 'REJECTED' && !rejectionReason) {
    throw new IngestionValidationError('Rejection reason is required');
  }
  if (
    input.sortOrder !== undefined &&
    (!Number.isInteger(input.sortOrder) || input.sortOrder < 0 || input.sortOrder > 10_000)
  ) {
    throw new IngestionValidationError('Invalid sort order');
  }

  return prisma.$transaction(
    async (tx) => {
      const draft = await tx.ingestionDraft.findUnique({
        where: { id: draftId },
        select: { status: true, version: true },
      });
      if (!draft) throw new IngestionNotFoundError('Draft not found');
      if (draft.version !== input.draftVersion)
        throw new IngestionConflictError('Draft version conflict');
      if (!canEditDraft(draft.status as DraftStatus))
        throw new IngestionConflictError('Draft cannot be edited');
      const asset = await tx.ingestionAsset.findFirst({ where: { id: assetId, draftId } });
      if (!asset) throw new IngestionNotFoundError('Asset not found');
      if (['PROMOTING', 'PROMOTED'].includes(asset.status))
        throw new IngestionConflictError('Promoted asset cannot be edited');
      if (
        asset.acquisitionStatus === IngestionAssetAcquisitionStatus.QUEUED ||
        asset.acquisitionStatus === IngestionAssetAcquisitionStatus.ACQUIRING
      ) {
        throw new IngestionConflictError('Asset acquisition is in progress');
      }

      if (input.isCover)
        await tx.ingestionAsset.updateMany({
          where: { draftId, isCover: true, id: { not: assetId } },
          data: { isCover: false },
        });
      const updated = await tx.ingestionAsset.update({
        where: { id: assetId },
        data: {
          status: input.status as IngestionAssetStatus,
          authorization: input.authorization,
          sourceName,
          author,
          copyrightNotice,
          authorizationNote,
          caption,
          isCover: input.isCover ?? asset.isCover,
          sortOrder: input.sortOrder ?? asset.sortOrder,
          rejectionReason: input.status === 'REJECTED' ? rejectionReason : null,
          reviewedById: adminId,
          reviewedAt: new Date(),
        },
      });
      const versionUpdate = await tx.ingestionDraft.updateMany({
        where: { id: draftId, version: input.draftVersion },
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
          draftVersion: input.draftVersion + 1,
          changes: [
            'status',
            'authorization',
            'sourceName',
            'author',
            'copyrightNotice',
            'authorizationNote',
            'caption',
            'isCover',
            'sortOrder',
          ],
          metadata: { fromStatus: asset.status, toStatus: input.status },
        },
      });
      return { asset: updated, draftVersion: input.draftVersion + 1 };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}
