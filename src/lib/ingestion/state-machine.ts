export const DRAFT_STATUSES = {
  PENDING: 'PENDING',
  IN_REVIEW: 'IN_REVIEW',
  APPROVED: 'APPROVED',
  PUBLISHING: 'PUBLISHING',
  PUBLISHED: 'PUBLISHED',
  REJECTED: 'REJECTED',
  NEEDS_REVISION: 'NEEDS_REVISION',
  PUBLISH_FAILED: 'PUBLISH_FAILED',
} as const;

export type DraftStatus = (typeof DRAFT_STATUSES)[keyof typeof DRAFT_STATUSES];

const TRANSITIONS: Record<DraftStatus, ReadonlySet<DraftStatus>> = {
  [DRAFT_STATUSES.PENDING]: new Set([
    DRAFT_STATUSES.IN_REVIEW,
    DRAFT_STATUSES.REJECTED,
  ]),
  [DRAFT_STATUSES.IN_REVIEW]: new Set([
    DRAFT_STATUSES.PENDING,
    DRAFT_STATUSES.APPROVED,
    DRAFT_STATUSES.REJECTED,
    DRAFT_STATUSES.NEEDS_REVISION,
  ]),
  [DRAFT_STATUSES.APPROVED]: new Set([
    DRAFT_STATUSES.IN_REVIEW,
    DRAFT_STATUSES.PUBLISHING,
  ]),
  [DRAFT_STATUSES.PUBLISHING]: new Set([
    DRAFT_STATUSES.PUBLISHED,
    DRAFT_STATUSES.PUBLISH_FAILED,
  ]),
  [DRAFT_STATUSES.PUBLISHED]: new Set(),
  [DRAFT_STATUSES.REJECTED]: new Set([DRAFT_STATUSES.IN_REVIEW]),
  [DRAFT_STATUSES.NEEDS_REVISION]: new Set([
    DRAFT_STATUSES.IN_REVIEW,
    DRAFT_STATUSES.REJECTED,
  ]),
  [DRAFT_STATUSES.PUBLISH_FAILED]: new Set([
    DRAFT_STATUSES.IN_REVIEW,
    DRAFT_STATUSES.PUBLISHING,
  ]),
};

export function isDraftTransitionAllowed(
  from: DraftStatus,
  to: DraftStatus,
): boolean {
  return from === to || TRANSITIONS[from].has(to);
}

export function assertDraftTransition(
  from: DraftStatus,
  to: DraftStatus,
): void {
  if (!isDraftTransitionAllowed(from, to)) {
    throw new Error(`不允许将草稿状态从 ${from} 变更为 ${to}`);
  }
}

export function canEditDraft(status: DraftStatus): boolean {
  const editableStatuses = new Set<DraftStatus>([
    DRAFT_STATUSES.PENDING,
    DRAFT_STATUSES.IN_REVIEW,
    DRAFT_STATUSES.NEEDS_REVISION,
    DRAFT_STATUSES.PUBLISH_FAILED,
  ]);
  return editableStatuses.has(status);
}

export function canPublishDraft(status: DraftStatus): boolean {
  return status === DRAFT_STATUSES.APPROVED || status === DRAFT_STATUSES.PUBLISH_FAILED;
}
