import {
  IngestionActorType,
  IngestionAuditAction,
  IngestionDraftStatus,
  IngestionPriority,
  IngestionTargetType,
  IngestionVerificationStatus,
  Prisma,
} from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { addManualOverrides, type EditorPatch } from './editor-overrides';
import { parseHongKongDateTime } from './hong-kong-time';
import { assertDraftTransition, canEditDraft, type DraftStatus } from './state-machine';

export class IngestionConflictError extends Error {}
export class IngestionValidationError extends Error {}
export class IngestionNotFoundError extends Error {}

const MAX = {
  title: 500,
  summary: 5_000,
  content: 100_000,
  sourceName: 200,
  url: 2_048,
  category: 100,
  tags: 20,
  tag: 50,
  reason: 2_000,
} as const;

export interface DraftEditorInput {
  version: number;
  editorTitle?: string | null;
  editorSummary?: string | null;
  editorContent?: string | null;
  editorSourceName?: string | null;
  editorOriginalUrl?: string | null;
  editorPublishedAt?: string | null;
  editorCategory?: string | null;
  editorTags?: string[];
  editorRelatedContent?: unknown;
  editorMetadata?: unknown;
  targetType?: IngestionTargetType | null;
  priority?: IngestionPriority;
  verificationStatus?: IngestionVerificationStatus;
  includeInTimeline?: boolean;
}

export type DraftTransitionAction =
  | 'start_review'
  | 'defer'
  | 'reject'
  | 'request_revision'
  | 'approve';

export interface DraftTransitionInput {
  version: number;
  action: DraftTransitionAction;
  reason?: string;
}

function assertVersion(version: number) {
  if (!Number.isInteger(version) || version < 1) {
    throw new IngestionValidationError('version 必须是正整数');
  }
}

function optionalText(value: unknown, name: string, maxLength: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new IngestionValidationError(`${name} 必须是字符串`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) throw new IngestionValidationError(`${name} 超出长度限制`);
  return trimmed || null;
}

function optionalDate(value: unknown): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new IngestionValidationError('发布时间格式无效');
  try {
    return parseHongKongDateTime(value);
  } catch {
    throw new IngestionValidationError('发布时间格式无效');
  }
}

function validateTags(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX.tags) {
    throw new IngestionValidationError(`标签最多 ${MAX.tags} 个`);
  }
  const tags = value.map((tag) => {
    if (typeof tag !== 'string') throw new IngestionValidationError('标签必须是字符串');
    const trimmed = tag.trim();
    if (!trimmed || trimmed.length > MAX.tag) {
      throw new IngestionValidationError(`标签长度必须为 1-${MAX.tag}`);
    }
    return trimmed;
  });
  return [...new Set(tags)];
}

function validateJson(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.JsonNull;
  try {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  } catch {
    throw new IngestionValidationError('关联内容必须是有效 JSON');
  }
}

const ALLOWED_RELATION_TARGETS = new Set([
  'social_post',
  'news_article',
  'sighting',
  'production',
  'performance',
  'endorsement',
  'interview',
  'livestream',
  'album',
  'magazine',
]);

const ALLOWED_RELATION_TYPES = new Set([
  'about',
  'sighting_of',
  'promotion_of',
  'stage_of',
  'related',
]);

function requiredText(value: unknown, name: string, maxLength: number): string {
  const parsed = optionalText(value, name, maxLength);
  if (!parsed) throw new IngestionValidationError(`${name} is required`);
  return parsed;
}

export function validateEditorRelatedContent(
  value: unknown,
): Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.JsonNull;
  if (!Array.isArray(value) || value.length > 50) {
    throw new IngestionValidationError('editorRelatedContent must contain at most 50 relations');
  }

  const seen = new Set<string>();
  const relations: Prisma.InputJsonObject[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new IngestionValidationError('Each relation must be an object');
    }
    const record = item as Record<string, unknown>;
    const targetType = requiredText(record.targetType, 'targetType', 50);
    const targetId = requiredText(record.targetId, 'targetId', 200);
    const relationType = requiredText(record.relationType, 'relationType', 50);
    if (!ALLOWED_RELATION_TARGETS.has(targetType)) {
      throw new IngestionValidationError('Unsupported relation targetType');
    }
    if (!ALLOWED_RELATION_TYPES.has(relationType)) {
      throw new IngestionValidationError('Unsupported relationType');
    }
    const note = optionalText(record.note, 'note', 1_000);
    const targetTitle = optionalText(record.targetTitle, 'targetTitle', 500);
    const targetSubtitle = optionalText(record.targetSubtitle, 'targetSubtitle', 500);
    const sortOrder = record.sortOrder;
    if (!Number.isInteger(sortOrder) || Number(sortOrder) < 0 || Number(sortOrder) > 10_000) {
      throw new IngestionValidationError('sortOrder must be an integer between 0 and 10000');
    }

    const key = `${targetType}:${targetId}:${relationType}`;
    if (seen.has(key)) continue;
    seen.add(key);
    relations.push({
      targetType,
      targetId,
      relationType,
      note: note ?? null,
      sortOrder: Number(sortOrder),
      targetTitle: targetTitle ?? null,
      targetSubtitle: targetSubtitle ?? null,
    });
  }
  return relations;
}

export function validateEditorMetadata(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new IngestionValidationError('editorMetadata must be an object');
  }

  const record = value as Record<string, unknown>;
  const mediaType = requiredText(record.mediaType, 'mediaType', 20).toUpperCase();
  if (!['VIDEO', 'AUDIO', 'TEXT'].includes(mediaType)) {
    throw new IngestionValidationError('mediaType must be VIDEO, AUDIO, or TEXT');
  }
  const host = optionalText(record.host, 'host', 200);
  const location = optionalText(record.location, 'location', 200);
  const duration = optionalText(record.duration, 'duration', 100);
  const embedUrl = optionalText(record.embedUrl, 'embedUrl', MAX.url);
  if (embedUrl) {
    try {
      const parsed = new URL(embedUrl);
      if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
        throw new Error('invalid');
      }
    } catch {
      throw new IngestionValidationError('embedUrl must be a valid HTTPS URL without credentials');
    }
  }

  return {
    mediaType,
    host: host ?? null,
    location: location ?? null,
    duration: duration ?? null,
    embedUrl: embedUrl ?? null,
  };
}

export function validateVerificationStatus(value: unknown): IngestionVerificationStatus {
  if (
    typeof value !== 'string' ||
    !Object.values(IngestionVerificationStatus).includes(value as IngestionVerificationStatus)
  ) {
    throw new IngestionValidationError('verificationStatus is invalid');
  }
  return value as IngestionVerificationStatus;
}

function buildSnapshot(draft: Record<string, unknown>): Prisma.InputJsonObject {
  return validateJson(draft) as Prisma.InputJsonObject;
}

export async function updateIngestionDraft(
  draftId: string,
  adminId: string,
  input: DraftEditorInput,
) {
  assertVersion(input.version);

  const data: Prisma.IngestionDraftUncheckedUpdateManyInput = {};
  const overridePatch: EditorPatch = {};

  const fieldDefinitions = [
    ['editorTitle', 'title', MAX.title],
    ['editorSummary', 'summary', MAX.summary],
    ['editorContent', 'content', MAX.content],
    ['editorSourceName', 'sourceName', MAX.sourceName],
    ['editorOriginalUrl', 'originalUrl', MAX.url],
    ['editorCategory', 'category', MAX.category],
  ] as const;

  for (const [databaseField, overrideField, maxLength] of fieldDefinitions) {
    const value = optionalText(input[databaseField], databaseField, maxLength);
    if (value !== undefined) {
      data[databaseField] = value;
      overridePatch[overrideField] = value;
    }
  }

  const publishedAt = optionalDate(input.editorPublishedAt);
  if (publishedAt !== undefined) {
    data.editorPublishedAt = publishedAt;
    overridePatch.publishedAt = publishedAt;
  }

  const tags = validateTags(input.editorTags);
  if (tags !== undefined) {
    data.editorTags = tags;
    overridePatch.tags = tags;
  }

  const relatedContent = validateEditorRelatedContent(input.editorRelatedContent);
  if (relatedContent !== undefined) {
    data.editorRelatedContent = relatedContent;
    overridePatch.relatedContent = input.editorRelatedContent;
  }

  const customOverrides: string[] = [];
  const editorMetadata = validateEditorMetadata(input.editorMetadata);
  if (editorMetadata !== undefined) {
    data.editorMetadata = editorMetadata;
    customOverrides.push('metadata');
  }

  if (input.targetType !== undefined) {
    if (
      input.targetType !== null &&
      !Object.values(IngestionTargetType).includes(input.targetType)
    ) {
      throw new IngestionValidationError('目标类型无效');
    }
    data.targetType = input.targetType;
    overridePatch.targetType = input.targetType;
  }
  if (input.priority !== undefined) {
    if (!Object.values(IngestionPriority).includes(input.priority)) {
      throw new IngestionValidationError('优先级无效');
    }
    data.priority = input.priority;
    overridePatch.priority = input.priority;
  }
  if (input.verificationStatus !== undefined) {
    data.verificationStatus = validateVerificationStatus(input.verificationStatus);
    customOverrides.push('verificationStatus');
  }
  if (input.includeInTimeline !== undefined) {
    if (typeof input.includeInTimeline !== 'boolean') {
      throw new IngestionValidationError('includeInTimeline 必须是布尔值');
    }
    data.includeInTimeline = input.includeInTimeline;
    overridePatch.includeInTimeline = input.includeInTimeline;
  }

  if (Object.keys(data).length === 0) throw new IngestionValidationError('没有可保存的字段');

  return prisma.$transaction(
    async (tx) => {
      const current = await tx.ingestionDraft.findUnique({ where: { id: draftId } });
      if (!current) throw new IngestionNotFoundError('草稿不存在');
      if (current.version !== input.version)
        throw new IngestionConflictError('草稿已被其他操作更新');
      if (!canEditDraft(current.status as DraftStatus)) {
        throw new IngestionConflictError('当前状态不允许编辑');
      }

      const retainedCustomOverrides = current.manualOverrides.filter((field) =>
        ['metadata', 'verificationStatus'].includes(field),
      );
      data.manualOverrides = [
        ...addManualOverrides(current.manualOverrides, overridePatch),
        ...new Set([...retainedCustomOverrides, ...customOverrides]),
      ];
      data.editorVersion = { increment: 1 };
      data.version = { increment: 1 };

      const result = await tx.ingestionDraft.updateMany({
        where: { id: draftId, version: input.version },
        data,
      });
      if (result.count !== 1) throw new IngestionConflictError('草稿版本冲突');

      const updated = await tx.ingestionDraft.findUniqueOrThrow({ where: { id: draftId } });
      await tx.ingestionDraftRevision.create({
        data: {
          draftId,
          version: updated.version,
          actorType: IngestionActorType.ADMIN,
          actorUserId: adminId,
          reason: 'ADMIN_EDIT',
          snapshot: buildSnapshot(updated as unknown as Record<string, unknown>),
        },
      });
      await tx.ingestionAudit.create({
        data: {
          draftId,
          actorType: IngestionActorType.ADMIN,
          actorUserId: adminId,
          action: IngestionAuditAction.EDITED,
          draftVersion: updated.version,
          changes: Object.keys(data),
        },
      });
      return updated;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

function getTransition(action: DraftTransitionAction) {
  switch (action) {
    case 'start_review':
      return { status: IngestionDraftStatus.IN_REVIEW, audit: IngestionAuditAction.REVIEW_STARTED };
    case 'defer':
      return { status: IngestionDraftStatus.PENDING, audit: IngestionAuditAction.EDITED };
    case 'reject':
      return { status: IngestionDraftStatus.REJECTED, audit: IngestionAuditAction.REJECTED };
    case 'request_revision':
      return {
        status: IngestionDraftStatus.NEEDS_REVISION,
        audit: IngestionAuditAction.REVISION_REQUESTED,
      };
    case 'approve':
      return { status: IngestionDraftStatus.APPROVED, audit: IngestionAuditAction.APPROVED };
  }
}

export async function transitionIngestionDraft(
  draftId: string,
  adminId: string,
  input: DraftTransitionInput,
) {
  assertVersion(input.version);
  if (!['start_review', 'defer', 'reject', 'request_revision', 'approve'].includes(input.action)) {
    throw new IngestionValidationError('操作无效');
  }
  const reason = optionalText(input.reason, 'reason', MAX.reason);
  if (['reject', 'request_revision'].includes(input.action) && !reason) {
    throw new IngestionValidationError('该操作必须填写原因');
  }
  const transition = getTransition(input.action);

  return prisma.$transaction(
    async (tx) => {
      const current = await tx.ingestionDraft.findUnique({ where: { id: draftId } });
      if (!current) throw new IngestionNotFoundError('草稿不存在');
      if (current.version !== input.version)
        throw new IngestionConflictError('草稿已被其他操作更新');
      try {
        assertDraftTransition(current.status as DraftStatus, transition.status as DraftStatus);
      } catch {
        throw new IngestionConflictError('当前状态不允许执行该操作');
      }

      const now = new Date();
      const data: Prisma.IngestionDraftUncheckedUpdateManyInput = {
        status: transition.status,
        version: { increment: 1 },
      };
      if (input.action === 'start_review') {
        data.reviewerId = adminId;
        data.reviewStartedAt = now;
      } else if (input.action === 'defer') {
        data.reviewerId = null;
      } else if (input.action === 'reject') {
        data.reviewerId = adminId;
        data.reviewedAt = now;
        data.rejectedAt = now;
        data.rejectionReason = reason;
      } else if (input.action === 'request_revision') {
        data.reviewerId = adminId;
        data.reviewedAt = now;
        data.revisionReason = reason;
      } else if (input.action === 'approve') {
        data.reviewerId = adminId;
        data.reviewedAt = now;
        data.approvedAt = now;
        data.rejectionReason = null;
        data.revisionReason = null;
      }

      const result = await tx.ingestionDraft.updateMany({
        where: { id: draftId, version: input.version },
        data,
      });
      if (result.count !== 1) throw new IngestionConflictError('草稿版本冲突');
      const updated = await tx.ingestionDraft.findUniqueOrThrow({ where: { id: draftId } });

      await tx.ingestionAudit.create({
        data: {
          draftId,
          actorType: IngestionActorType.ADMIN,
          actorUserId: adminId,
          action: transition.audit,
          fromStatus: current.status,
          toStatus: transition.status,
          draftVersion: updated.version,
          metadata: reason ? { reason } : undefined,
        },
      });
      return updated;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}
