import {
  AdminNotificationSeverity,
  AdminNotificationType,
  IngestionActorType,
  IngestionAssetAuthorization,
  IngestionAssetStatus,
  IngestionAssetType,
  IngestionAuditAction,
  IngestionDraftStatus,
  IngestionRunStatus,
  IngestionSourceStatus,
  Prisma,
} from '@/generated/prisma/client';
import { getHongKongDayWindow, notifyActiveAdmins } from '@/lib/admin-notifications';
import { prisma } from '@/lib/db';
import {
  createDraftIdempotencyKey,
  normalizeIngestionUrl,
  sha256Text,
} from '@/lib/ingestion/dedupe';
import type { IngestionDraftV1, IngestionRunOutcome, IngestionSubmissionV1 } from './contracts';

export class AgentIngestionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface AgentIngestionContext {
  credentialId?: string;
  requestId?: string;
  adminId?: string;
}

export interface AgentIngestionResult {
  runId: string;
  sourceId: string;
  createdDrafts: Array<{ clientDraftId: string; draftId: string }>;
  duplicateDrafts: Array<{ clientDraftId: string; draftId: string }>;
}

function jsonValue(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (value === null || value === undefined) return Prisma.JsonNull;
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function runStatus(outcome: IngestionRunOutcome): IngestionRunStatus {
  if (outcome === 'SUCCESS') return IngestionRunStatus.SUCCEEDED;
  if (outcome === 'PARTIAL') return IngestionRunStatus.PARTIAL;
  if (outcome === 'INACCESSIBLE') return IngestionRunStatus.ACCESS_RESTRICTED;
  return IngestionRunStatus.FAILED;
}

function nextSourceStatus(current: IngestionSourceStatus, outcome: IngestionRunOutcome) {
  if (outcome === 'INACCESSIBLE') return IngestionSourceStatus.ACCESS_RESTRICTED;
  if (outcome === 'SUCCESS' && current !== IngestionSourceStatus.UNVERIFIED)
    return IngestionSourceStatus.VERIFIED;
  return current;
}

function draftHashes(draft: IngestionDraftV1) {
  return {
    contentHash: draft.rawText ? sha256Text(draft.rawText) : null,
    titleHash: sha256Text(draft.originalTitle.trim().toLocaleLowerCase()),
  };
}

function hasAiAnalysis(draft: IngestionDraftV1) {
  return Boolean(
    draft.aiTitle ||
    draft.aiSummary ||
    draft.aiCategory ||
    draft.aiModel ||
    draft.tags?.length ||
    draft.relationSuggestions?.length ||
    draft.uncertainties?.length,
  );
}

async function dispatchIngestionNotifications(
  submission: IngestionSubmissionV1,
  result: AgentIngestionResult,
) {
  const source = await prisma.ingestionSource.findUnique({
    where: { id: result.sourceId },
    select: { id: true, name: true, isOfficial: true },
  });
  if (!source) return;

  const createdByClientId = new Map(
    result.createdDrafts.map((draft) => [draft.clientDraftId, draft.draftId]),
  );
  const official = source.isOfficial;
  for (const candidate of submission.drafts) {
    const draftId = createdByClientId.get(candidate.clientDraftId);
    if (!draftId) continue;
    if (candidate.exclusiveCandidate) {
      await notifyActiveAdmins({
        type: AdminNotificationType.EXCLUSIVE_DRAFT,
        severity:
          candidate.priority === 'S'
            ? AdminNotificationSeverity.CRITICAL
            : AdminNotificationSeverity.WARNING,
        title: `独家候选：${candidate.originalTitle}`.slice(0, 160),
        message: `来源 ${source.name} 提交了一条独家候选，需人工核实原始内容与证据。`,
        dedupeKey: `exclusive-draft:${draftId}`,
        draftId,
        sourceId: source.id,
        actionUrl: `/admin/review/${draftId}`,
      });
    }
    if (official) {
      await notifyActiveAdmins({
        type: AdminNotificationType.OFFICIAL_DRAFT,
        severity: AdminNotificationSeverity.WARNING,
        title: `官方来源更新：${candidate.originalTitle}`.slice(0, 160),
        message: `管理员已标记为官方的来源 ${source.name} 提交了新候选。`,
        dedupeKey: `official-draft:${draftId}`,
        draftId,
        sourceId: source.id,
        actionUrl: `/admin/review/${draftId}`,
      });
    }
  }

  if (submission.run.outcome === 'FAILED' || submission.run.outcome === 'INACCESSIBLE') {
    await notifyActiveAdmins({
      type: AdminNotificationType.SOURCE_FAILURE,
      severity:
        submission.run.outcome === 'INACCESSIBLE'
          ? AdminNotificationSeverity.WARNING
          : AdminNotificationSeverity.CRITICAL,
      title: `采集渠道异常：${source.name}`,
      message:
        submission.run.errors?.[0]?.message ||
        (submission.run.outcome === 'INACCESSIBLE' ? '渠道访问受限。' : '渠道采集失败。'),
      dedupeKey: `source-failure:${result.runId}`,
      sourceId: source.id,
      actionUrl: '/admin/sources',
    });
  }

  if (result.createdDrafts.length > 0) {
    const pendingReview = await prisma.ingestionDraft.count({
      where: {
        status: {
          in: [
            IngestionDraftStatus.PENDING,
            IngestionDraftStatus.IN_REVIEW,
            IngestionDraftStatus.NEEDS_REVISION,
            IngestionDraftStatus.PUBLISH_FAILED,
          ],
        },
      },
    });
    const threshold = [100, 50, 20].find((value) => pendingReview >= value);
    if (threshold) {
      const { dateKey } = getHongKongDayWindow();
      await notifyActiveAdmins({
        type: AdminNotificationType.REVIEW_BACKLOG,
        severity:
          pendingReview >= 100
            ? AdminNotificationSeverity.CRITICAL
            : AdminNotificationSeverity.WARNING,
        title: `待审核积压已达 ${pendingReview} 条`,
        message: `当前待处理草稿达到 ${threshold} 条提醒阈值，请安排审核。`,
        dedupeKey: `review-backlog:${dateKey}:${threshold}`,
        actionUrl: '/admin/review',
        metadata: { pendingReview, threshold },
      });
    }
  }
}

export async function persistAgentSubmission(
  submission: IngestionSubmissionV1,
  context: AgentIngestionContext,
  retryCount = 0,
): Promise<AgentIngestionResult> {
  if (!context.credentialId && !context.adminId) {
    throw new AgentIngestionError('ACTOR_REQUIRED', 'Ingestion actor is required', 500);
  }
  const actorType = context.adminId ? IngestionActorType.ADMIN : IngestionActorType.AGENT;
  try {
    const result = await prisma.$transaction(
      async (tx) => {
        const source = await tx.ingestionSource.findUnique({
          where: { key: submission.run.sourceKey },
        });
        if (!source)
          throw new AgentIngestionError('SOURCE_NOT_CONFIGURED', 'Source is not configured', 422);
        if (!source.isEnabled || source.status === IngestionSourceStatus.DISABLED) {
          throw new AgentIngestionError('SOURCE_DISABLED', 'Source is disabled', 409);
        }
        if (source.status === IngestionSourceStatus.UNVERIFIED) {
          throw new AgentIngestionError(
            'SOURCE_UNVERIFIED',
            'Source must be verified by an administrator',
            409,
          );
        }
        const existingRun = context.credentialId
          ? await tx.ingestionRun.findUnique({
              where: {
                agentCredentialId_externalRunId: {
                  agentCredentialId: context.credentialId,
                  externalRunId: submission.run.clientRunId,
                },
              },
              include: { drafts: { select: { id: true, rawPayload: true } } },
            })
          : await tx.ingestionRun.findFirst({
              where: {
                sourceId: source.id,
                agentCredentialId: null,
                externalRunId: submission.run.clientRunId,
              },
              include: { drafts: { select: { id: true, rawPayload: true } } },
            });
        if (existingRun) {
          return {
            runId: existingRun.id,
            sourceId: source.id,
            createdDrafts: [],
            duplicateDrafts: existingRun.drafts.map((draft) => ({
              clientDraftId:
                typeof draft.rawPayload === 'object' &&
                draft.rawPayload &&
                'clientDraftId' in draft.rawPayload
                  ? String(draft.rawPayload.clientDraftId)
                  : draft.id,
              draftId: draft.id,
            })),
          };
        }

        const startedAt = new Date(submission.run.startedAt);
        const finishedAt = new Date(submission.run.finishedAt);
        const run = await tx.ingestionRun.create({
          data: {
            sourceId: source.id,
            agentCredentialId: context.credentialId,
            externalRunId: submission.run.clientRunId,
            status: runStatus(submission.run.outcome),
            startedAt,
            finishedAt,
            durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
            fetchedCount: submission.run.discoveredCount,
            duplicateCount: submission.run.duplicateCount,
            failedCount: submission.run.failedCount,
            restrictedCount: submission.run.outcome === 'INACCESSIBLE' ? 1 : 0,
            cursorAfter: submission.run.checkpoint
              ? { checkpoint: submission.run.checkpoint }
              : undefined,
            metrics: jsonValue({
              collectorVersion: submission.run.collectorVersion,
              errors: submission.run.errors || [],
            }),
            errorCode: submission.run.errors?.[0]?.code,
            errorMessage: submission.run.errors?.[0]?.message,
          },
        });
        const createdDrafts: AgentIngestionResult['createdDrafts'] = [];
        const duplicateDrafts: AgentIngestionResult['duplicateDrafts'] = [];
        for (const draft of submission.drafts) {
          const normalizedUrl = normalizeIngestionUrl(draft.canonicalUrl || draft.originalUrl);
          const hashes = draftHashes(draft);
          const idempotencyKey = createDraftIdempotencyKey({
            sourceKey: submission.run.sourceKey,
            externalContentId: draft.externalContentId,
            normalizedUrl,
            contentHash: hashes.contentHash,
          });
          const identities: Prisma.IngestionDraftWhereInput[] = [
            { idempotencyKey },
            { normalizedUrl },
          ];
          if (draft.externalContentId)
            identities.push({ sourceId: source.id, externalContentId: draft.externalContentId });
          const existing = await tx.ingestionDraft.findFirst({
            where: { OR: identities },
            select: { id: true },
          });
          if (existing) {
            duplicateDrafts.push({ clientDraftId: draft.clientDraftId, draftId: existing.id });
            continue;
          }

          const created = await tx.ingestionDraft.create({
            data: {
              sourceId: source.id,
              runId: run.id,
              agentRequestId: context.requestId,
              idempotencyKey,
              externalContentId: draft.externalContentId,
              originalUrl: draft.originalUrl,
              normalizedUrl,
              originalTitle: draft.originalTitle,
              originalContent: draft.rawText,
              originalLanguage: draft.language,
              originalSourceName: draft.sourceName,
              originalPlatform: draft.sourcePlatform,
              originalPublishedAt: draft.originalPublishedAt
                ? new Date(draft.originalPublishedAt)
                : null,
              collectedAt: new Date(draft.collectedAt),
              rawPayload: jsonValue(draft),
              contentHash: hashes.contentHash,
              titleHash: hashes.titleHash,
              aiTitle: draft.aiTitle,
              aiSummary: draft.aiSummary,
              aiTargetType: draft.targetType,
              aiCategory: draft.aiCategory,
              aiTags: draft.tags || [],
              aiRelatedContent: jsonValue(draft.relationSuggestions),
              aiPriority: draft.priority,
              aiIsExclusive: draft.exclusiveCandidate,
              aiUncertainties: jsonValue(draft.uncertainties),
              aiModel: draft.aiModel,
              aiSchemaVersion: submission.schemaVersion,
              aiProcessedAt: hasAiAnalysis(draft)
                ? new Date(draft.aiProcessedAt || submission.submittedAt)
                : null,
              aiVersion: hasAiAnalysis(draft) ? 1 : 0,
              targetType: null,
              priority: draft.priority,
              status: IngestionDraftStatus.PENDING,
            },
          });
          const draftAssets = submission.assets.filter(
            (asset) => asset.clientDraftId === draft.clientDraftId,
          );
          for (const asset of draftAssets) {
            const normalizedAssetUrl = normalizeIngestionUrl(asset.sourceUrl);
            const createdAsset = await tx.ingestionAsset.create({
              data: {
                draftId: created.id,
                type: asset.type as IngestionAssetType,
                originalUrl: asset.sourceUrl,
                normalizedUrl: normalizedAssetUrl,
                localObjectKey: asset.localCacheKey,
                fileHash: asset.sha256?.toLowerCase(),
                perceptualHash: asset.perceptualHash,
                mimeType: asset.mimeType,
                fileSize: asset.byteSize,
                width: asset.width,
                height: asset.height,
                duration: asset.durationSeconds,
                sourceName: draft.sourceName,
                author: asset.credit,
                copyrightNotice: asset.rightsNote,
                authorization: asset.rightsStatus as IngestionAssetAuthorization,
                authorizationNote: asset.rightsNote,
                status: IngestionAssetStatus.PENDING,
                isCover: asset.suggestedCover || false,
                sortOrder: asset.sortOrder || 0,
                caption: asset.caption,
              },
            });
            await tx.ingestionAudit.create({
              data: {
                draftId: created.id,
                assetId: createdAsset.id,
                sourceId: source.id,
                runId: run.id,
                actorType,
                actorUserId: context.adminId,
                agentCredentialId: context.credentialId,
                action: IngestionAuditAction.INGESTED,
                draftVersion: created.version,
                metadata: { clientAssetId: asset.clientAssetId },
              },
            });
          }
          await tx.ingestionDraftRevision.create({
            data: {
              draftId: created.id,
              version: created.version,
              actorType,
              actorUserId: context.adminId,
              agentCredentialId: context.credentialId,
              reason: 'INGESTED',
              snapshot: jsonValue(created),
            },
          });
          await tx.ingestionAudit.create({
            data: {
              draftId: created.id,
              sourceId: source.id,
              runId: run.id,
              actorType,
              actorUserId: context.adminId,
              agentCredentialId: context.credentialId,
              action: IngestionAuditAction.INGESTED,
              toStatus: IngestionDraftStatus.PENDING,
              draftVersion: created.version,
              metadata: { clientDraftId: draft.clientDraftId, assetCount: draftAssets.length },
            },
          });
          if (hasAiAnalysis(draft)) {
            await tx.ingestionAudit.create({
              data: {
                draftId: created.id,
                sourceId: source.id,
                runId: run.id,
                actorType,
                actorUserId: context.adminId,
                agentCredentialId: context.credentialId,
                action: IngestionAuditAction.AI_PROCESSED,
                draftVersion: created.version,
                metadata: {
                  schemaVersion: submission.schemaVersion,
                  model: draft.aiModel || null,
                },
              },
            });
          }
          createdDrafts.push({ clientDraftId: draft.clientDraftId, draftId: created.id });
        }
        await tx.ingestionRun.update({
          where: { id: run.id },
          data: {
            createdCount: createdDrafts.length,
            duplicateCount: submission.run.duplicateCount + duplicateDrafts.length,
          },
        });
        const successful = ['SUCCESS', 'PARTIAL'].includes(submission.run.outcome);
        await tx.ingestionSource.update({
          where: { id: source.id },
          data: {
            status: nextSourceStatus(source.status, submission.run.outcome),
            lastSuccessAt: successful ? finishedAt : source.lastSuccessAt,
            lastFailureAt: successful ? source.lastFailureAt : finishedAt,
            consecutiveFailures: successful ? 0 : { increment: 1 },
            lastErrorCode: successful
              ? null
              : submission.run.errors?.[0]?.code || submission.run.outcome,
            lastErrorMessage: successful ? null : submission.run.errors?.[0]?.message,
            nextCheckAt: new Date(finishedAt.getTime() + source.checkIntervalMinutes * 60_000),
            cursor: submission.run.checkpoint
              ? { checkpoint: submission.run.checkpoint }
              : source.cursor || undefined,
          },
        });
        await tx.ingestionAudit.create({
          data: {
            sourceId: source.id,
            runId: run.id,
            actorType,
            actorUserId: context.adminId,
            agentCredentialId: context.credentialId,
            action: IngestionAuditAction.INGESTED,
            metadata: {
              createdCount: createdDrafts.length,
              duplicateCount: duplicateDrafts.length,
              outcome: submission.run.outcome,
            },
          },
        });
        return { runId: run.id, sourceId: source.id, createdDrafts, duplicateDrafts };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 },
    );
    await dispatchIngestionNotifications(submission, result).catch((error) => {
      console.error('Failed to create ingestion notifications:', error);
    });
    return result;
  } catch (error) {
    if (
      retryCount < 2 &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === 'P2002' || error.code === 'P2034')
    ) {
      return persistAgentSubmission(submission, context, retryCount + 1);
    }
    throw error;
  }
}
