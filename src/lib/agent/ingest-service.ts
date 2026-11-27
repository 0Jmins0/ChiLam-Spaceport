import {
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
    return await prisma.$transaction(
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
              aiSummary: draft.aiSummary,
              aiTargetType: draft.targetType,
              aiTags: draft.tags || [],
              aiRelatedContent: jsonValue(draft.relationSuggestions),
              aiPriority: draft.priority,
              aiIsExclusive: draft.exclusiveCandidate,
              aiUncertainties: jsonValue(draft.uncertainties),
              aiSchemaVersion: submission.schemaVersion,
              aiProcessedAt:
                draft.aiSummary || draft.tags?.length ? new Date(submission.submittedAt) : null,
              aiVersion: 1,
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
          if (draft.aiSummary || draft.tags?.length || draft.relationSuggestions?.length) {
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
                metadata: { schemaVersion: submission.schemaVersion },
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
