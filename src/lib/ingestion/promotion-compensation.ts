export interface PromotionUploadRecord {
  event?: unknown;
  objectKey?: unknown;
  leaseExpiresAt?: unknown;
  objectExistedBeforeUpload?: unknown;
}

export interface PromotionCleanupDecisionInput {
  commandStillOwned: boolean;
  mediaReferenceExists: boolean;
  objectExistedBeforeUpload: boolean | null;
}

export type PromotionCleanupDecision =
  | { deleteObject: true; reason: 'NEW_UNREFERENCED_OBJECT' }
  | {
      deleteObject: false;
      reason:
        | 'COMMAND_NO_LONGER_OWNED'
        | 'MEDIA_REFERENCE_EXISTS'
        | 'OBJECT_PREEXISTED'
        | 'UPLOAD_PROVENANCE_UNKNOWN';
    };

export interface PromotionCleanupResult {
  attempted: boolean;
  deleted: boolean;
  reason: PromotionCleanupDecision['reason'];
  error: string | null;
}

export function findPromotionUploadProvenance(
  records: unknown[],
  objectKey: string,
  leaseExpiresAt: string,
): boolean | null {
  for (const value of records) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as PromotionUploadRecord;
    if (
      record.event === 'asset_promotion.upload_authorized' &&
      record.objectKey === objectKey &&
      record.leaseExpiresAt === leaseExpiresAt &&
      typeof record.objectExistedBeforeUpload === 'boolean'
    ) {
      return record.objectExistedBeforeUpload;
    }
  }
  return null;
}

export function decidePromotionCleanup(
  input: PromotionCleanupDecisionInput,
): PromotionCleanupDecision {
  if (!input.commandStillOwned) {
    return { deleteObject: false, reason: 'COMMAND_NO_LONGER_OWNED' };
  }
  if (input.mediaReferenceExists) {
    return { deleteObject: false, reason: 'MEDIA_REFERENCE_EXISTS' };
  }
  if (input.objectExistedBeforeUpload === true) {
    return { deleteObject: false, reason: 'OBJECT_PREEXISTED' };
  }
  if (input.objectExistedBeforeUpload === null) {
    return { deleteObject: false, reason: 'UPLOAD_PROVENANCE_UNKNOWN' };
  }
  return { deleteObject: true, reason: 'NEW_UNREFERENCED_OBJECT' };
}

export async function executePromotionCleanup(
  decision: PromotionCleanupDecision,
  deleteObject: () => Promise<void>,
): Promise<PromotionCleanupResult> {
  if (!decision.deleteObject) {
    return {
      attempted: false,
      deleted: false,
      reason: decision.reason,
      error: null,
    };
  }
  try {
    await deleteObject();
    return {
      attempted: true,
      deleted: true,
      reason: decision.reason,
      error: null,
    };
  } catch (error) {
    return {
      attempted: true,
      deleted: false,
      reason: decision.reason,
      error: error instanceof Error ? error.message : 'Unknown R2 cleanup error',
    };
  }
}

export function formatPromotionCommitFailure(
  primaryError: unknown,
  cleanup: PromotionCleanupResult,
) {
  const primaryMessage =
    primaryError instanceof Error ? primaryError.message : 'Unknown database transaction error';
  const cleanupMessage = cleanup.error
    ? cleanup.attempted
      ? `R2_CLEANUP_FAILED: ${cleanup.error}`
      : `PROMOTION_COMPENSATION_FAILED: ${cleanup.error}`
    : cleanup.deleted
      ? 'R2_CLEANUP_SUCCEEDED'
      : `R2_CLEANUP_SKIPPED: ${cleanup.reason}`;
  return `DB_COMMIT_FAILED: ${primaryMessage}; ${cleanupMessage}`;
}
