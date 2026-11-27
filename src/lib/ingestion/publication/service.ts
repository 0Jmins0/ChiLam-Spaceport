import {
  AdminNotificationSeverity,
  AdminNotificationType,
  IngestionActorType,
  IngestionAuditAction,
  IngestionDraftStatus,
  IngestionPublicationStatus,
  IngestionTargetType,
  Prisma,
  UserRole,
} from '@/generated/prisma/client';
import { notifyActiveAdmins } from '@/lib/admin-notifications';
import { prisma } from '@/lib/db';

import {
  PublicationConflictError,
  PublicationFailedError,
  PublicationNotFoundError,
  PublicationValidationError,
} from './errors';
import {
  buildStableSlug,
  buildTagSlug,
  createPublicationKey,
  parseInterviewMetadata,
  parseRelationSuggestions,
  resolveDraftFields,
  selectPublishableAssets,
} from './helpers';
import {
  PUBLICATION_TARGETS,
  type PublicationResult,
  type PublicationTarget,
  type RelationSuggestion,
} from './types';

type DatabaseClient = typeof prisma;
type TransactionClient = Prisma.TransactionClient;

const TRANSACTION_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  maxWait: 5_000,
  timeout: 20_000,
} as const;

const STALE_PUBLICATION_MS = 15 * 60 * 1000;

function assertExpectedVersion(version: number): void {
  if (!Number.isInteger(version) || version < 1) {
    throw new PublicationValidationError('expectedVersion must be a positive integer');
  }
}

function targetIdFromPublication(publication: {
  newsArticleId: string | null;
  socialPostId: string | null;
  interviewId: string | null;
}): string | null {
  return publication.newsArticleId ?? publication.socialPostId ?? publication.interviewId;
}

function toIdempotentResult(
  draftId: string,
  publication: {
    id: string;
    targetType: IngestionTargetType;
    newsArticleId: string | null;
    socialPostId: string | null;
    interviewId: string | null;
  },
): PublicationResult {
  const targetId = targetIdFromPublication(publication);
  if (!targetId) {
    throw new PublicationConflictError('Published record is missing its formal content ID');
  }
  return {
    publicationId: publication.id,
    draftId,
    targetType: publication.targetType as PublicationTarget,
    targetId,
    status: 'PUBLISHED',
    idempotent: true,
  };
}

async function claimPublication(
  db: DatabaseClient,
  draftId: string,
  adminId: string,
  expectedVersion: number,
) {
  return db.$transaction(async (tx) => {
    const admin = await tx.user.findFirst({
      where: { id: adminId, role: UserRole.ADMIN, isActive: true },
      select: { id: true },
    });
    if (!admin) throw new PublicationValidationError('Active administrator is required');

    const draft = await tx.ingestionDraft.findUnique({
      where: { id: draftId },
      include: {
        publication: true,
        assets: {
          select: {
            id: true,
            type: true,
            status: true,
            authorization: true,
            promotedMediaId: true,
            isCover: true,
            sortOrder: true,
          },
        },
      },
    });
    if (!draft) throw new PublicationNotFoundError('Ingestion draft not found');

    if (
      draft.publication?.status === IngestionPublicationStatus.PUBLISHED &&
      draft.status === IngestionDraftStatus.PUBLISHED
    ) {
      return { published: toIdempotentResult(draftId, draft.publication) } as const;
    }
    if (draft.version !== expectedVersion) {
      throw new PublicationConflictError('Draft version conflict');
    }
    if (
      draft.status !== IngestionDraftStatus.APPROVED &&
      draft.status !== IngestionDraftStatus.PUBLISH_FAILED
    ) {
      throw new PublicationConflictError('Only APPROVED or PUBLISH_FAILED drafts can be published');
    }
    if (!draft.targetType) {
      throw new PublicationValidationError('Administrator must select a target type');
    }

    selectPublishableAssets(draft.assets);
    const targetType = draft.targetType as PublicationTarget;
    const publicationKey = createPublicationKey(draft.id, targetType);
    if (
      draft.publication &&
      (draft.publication.targetType !== draft.targetType ||
        draft.publication.publicationKey !== publicationKey)
    ) {
      throw new PublicationConflictError('Existing publication target does not match draft');
    }

    const now = new Date();
    const claimed = await tx.ingestionDraft.updateMany({
      where: {
        id: draftId,
        version: expectedVersion,
        status: { in: [IngestionDraftStatus.APPROVED, IngestionDraftStatus.PUBLISH_FAILED] },
      },
      data: {
        status: IngestionDraftStatus.PUBLISHING,
        version: { increment: 1 },
      },
    });
    if (claimed.count !== 1) {
      throw new PublicationConflictError('Draft was claimed by another publication request');
    }

    const publication = await tx.ingestionPublication.upsert({
      where: { draftId },
      create: {
        draftId,
        publicationKey,
        targetType: draft.targetType,
        status: IngestionPublicationStatus.PUBLISHING,
        attemptCount: 1,
        requestedById: adminId,
        startedAt: now,
      },
      update: {
        status: IngestionPublicationStatus.PUBLISHING,
        attemptCount: { increment: 1 },
        requestedById: adminId,
        startedAt: now,
        completedAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });

    await tx.ingestionAudit.create({
      data: {
        draftId,
        actorType: IngestionActorType.ADMIN,
        actorUserId: adminId,
        action:
          draft.status === IngestionDraftStatus.PUBLISH_FAILED
            ? IngestionAuditAction.PUBLISH_RETRIED
            : IngestionAuditAction.PUBLISH_STARTED,
        fromStatus: draft.status,
        toStatus: IngestionDraftStatus.PUBLISHING,
        draftVersion: expectedVersion + 1,
        metadata: { publicationId: publication.id, publicationKey },
      },
    });

    return {
      published: null,
      publicationId: publication.id,
      claimedVersion: expectedVersion + 1,
    } as const;
  }, TRANSACTION_OPTIONS);
}

async function recoverStalePublication(draftId: string, expectedVersion: number) {
  return prisma.$transaction(async (tx) => {
    const draft = await tx.ingestionDraft.findUnique({
      where: { id: draftId },
      include: { publication: true },
    });
    if (!draft) throw new PublicationNotFoundError('Ingestion draft not found');
    if (draft.status !== IngestionDraftStatus.PUBLISHING) return expectedVersion;
    if (draft.version !== expectedVersion)
      throw new PublicationConflictError('Draft version conflict');
    const publication = draft.publication;
    if (
      !publication ||
      publication.status !== IngestionPublicationStatus.PUBLISHING ||
      !publication.startedAt
    ) {
      throw new PublicationConflictError('Publication claim is inconsistent');
    }
    if (Date.now() - publication.startedAt.getTime() < STALE_PUBLICATION_MS) {
      throw new PublicationConflictError('Publication is still in progress');
    }
    await tx.ingestionPublication.update({
      where: { id: publication.id },
      data: {
        status: IngestionPublicationStatus.FAILED,
        lastErrorCode: 'STALE_CLAIM',
        lastErrorMessage: 'Publication claim expired before completion',
        lastFailedAt: new Date(),
      },
    });
    const recovered = await tx.ingestionDraft.updateMany({
      where: { id: draftId, version: expectedVersion, status: IngestionDraftStatus.PUBLISHING },
      data: { status: IngestionDraftStatus.PUBLISH_FAILED, version: { increment: 1 } },
    });
    if (recovered.count !== 1) throw new PublicationConflictError('Draft recovery conflict');
    await tx.ingestionAudit.create({
      data: {
        draftId,
        actorType: IngestionActorType.SYSTEM,
        action: IngestionAuditAction.PUBLISH_FAILED,
        fromStatus: IngestionDraftStatus.PUBLISHING,
        toStatus: IngestionDraftStatus.PUBLISH_FAILED,
        draftVersion: expectedVersion + 1,
        metadata: { publicationId: publication.id, error: 'STALE_CLAIM' },
      },
    });
    return expectedVersion + 1;
  }, TRANSACTION_OPTIONS);
}

function tagConnections(tags: readonly string[]) {
  return tags.map((name) => ({
    where: { name },
    create: { name, slug: buildTagSlug(name) },
  }));
}

function contentSourceType(targetType: PublicationTarget): string {
  if (targetType === PUBLICATION_TARGETS.NEWS_ARTICLE) return 'news_article';
  if (targetType === PUBLICATION_TARGETS.SOCIAL_POST) return 'social_post';
  return 'interview';
}

async function relationTargetExists(
  tx: TransactionClient,
  relation: RelationSuggestion,
): Promise<boolean> {
  const select = { id: true } as const;
  switch (relation.targetType) {
    case 'social_post':
      return Boolean(await tx.socialPost.findUnique({ where: { id: relation.targetId }, select }));
    case 'news_article':
      return Boolean(await tx.newsArticle.findUnique({ where: { id: relation.targetId }, select }));
    case 'sighting':
      return Boolean(await tx.sighting.findUnique({ where: { id: relation.targetId }, select }));
    case 'production':
      return Boolean(await tx.production.findUnique({ where: { id: relation.targetId }, select }));
    case 'performance':
      return Boolean(await tx.performance.findUnique({ where: { id: relation.targetId }, select }));
    case 'endorsement':
      return Boolean(await tx.endorsement.findUnique({ where: { id: relation.targetId }, select }));
    case 'interview':
      return Boolean(await tx.interview.findUnique({ where: { id: relation.targetId }, select }));
    case 'livestream':
      return Boolean(await tx.livestream.findUnique({ where: { id: relation.targetId }, select }));
    case 'album':
      return Boolean(await tx.album.findUnique({ where: { id: relation.targetId }, select }));
    case 'magazine':
      return Boolean(await tx.magazine.findUnique({ where: { id: relation.targetId }, select }));
    default:
      return false;
  }
}

async function createValidatedRelations(
  tx: TransactionClient,
  sourceType: string,
  sourceId: string,
  suggestions: readonly RelationSuggestion[],
): Promise<number> {
  let created = 0;
  for (const relation of suggestions) {
    if (relation.targetType === sourceType && relation.targetId === sourceId) continue;
    if (!(await relationTargetExists(tx, relation))) continue;
    await tx.contentRelation.create({
      data: {
        sourceType,
        sourceId,
        targetType: relation.targetType,
        targetId: relation.targetId,
        relationType: relation.relationType,
        note: relation.note,
        sortOrder: relation.sortOrder,
      },
    });
    created += 1;
  }
  return created;
}

async function allocateSlug(
  tx: TransactionClient,
  input: {
    title: string;
    draftId: string;
    targetType: PublicationTarget;
    publishedAt: Date;
  },
): Promise<string> {
  const initial = buildStableSlug(input);
  const records =
    input.targetType === PUBLICATION_TARGETS.INTERVIEW
      ? await tx.interview.findMany({
          where: { slug: { startsWith: initial } },
          select: { slug: true },
          take: 101,
        })
      : await tx.newsArticle.findMany({
          where: { slug: { startsWith: initial } },
          select: { slug: true },
          take: 101,
        });
  return buildStableSlug({ ...input, existingSlugs: records.map((record) => record.slug) });
}

async function createFormalContent(
  tx: TransactionClient,
  draft: Prisma.IngestionDraftGetPayload<{
    include: { publication: true; assets: true };
  }>,
): Promise<{ targetId: string; targetType: PublicationTarget }> {
  if (!draft.targetType)
    throw new PublicationValidationError('Administrator must select a target type');
  const targetType = draft.targetType as PublicationTarget;
  const fields = resolveDraftFields(draft);
  const assets = selectPublishableAssets(draft.assets);
  const mediaIds = assets.map((asset) => asset.promotedMediaId);
  const coverAsset = assets.find((asset) => asset.isCover) ?? assets[0];
  const coverMedia = coverAsset
    ? await tx.media.findUnique({ where: { id: coverAsset.promotedMediaId } })
    : null;
  const tags = tagConnections(fields.tags);

  if (targetType === PUBLICATION_TARGETS.NEWS_ARTICLE) {
    const slug = await allocateSlug(tx, {
      title: fields.title,
      draftId: draft.id,
      targetType,
      publishedAt: fields.publishedAt,
    });
    const article = await tx.newsArticle.create({
      data: {
        slug,
        originalUrl: fields.originalUrl,
        title: fields.title,
        summary: fields.summary,
        source: fields.sourceName,
        thumbnailUrl: coverMedia?.thumbnailUrl || coverMedia?.url || null,
        publishedAt: fields.publishedAt,
        contentText: fields.content,
        isFullCopy: false,
        isVisible: true,
        mediaItems: mediaIds.length ? { connect: mediaIds.map((id) => ({ id })) } : undefined,
        tags: tags.length ? { connectOrCreate: tags } : undefined,
      },
    });
    return { targetId: article.id, targetType };
  }

  if (targetType === PUBLICATION_TARGETS.SOCIAL_POST) {
    const post = await tx.socialPost.create({
      data: {
        platform: draft.originalPlatform,
        originalUrl: fields.originalUrl,
        originalId: draft.externalContentId,
        title: fields.title,
        summary: fields.summary,
        thumbnailUrl: coverMedia?.thumbnailUrl || coverMedia?.url || null,
        publishedAt: fields.publishedAt,
        contentText: fields.content,
        isFullCopy: false,
        importMethod: 'CRAWLER',
        isVisible: true,
        mediaItems: mediaIds.length ? { connect: mediaIds.map((id) => ({ id })) } : undefined,
        tags: tags.length ? { connectOrCreate: tags } : undefined,
      },
    });
    return { targetId: post.id, targetType };
  }

  if (targetType === PUBLICATION_TARGETS.INTERVIEW) {
    const slug = await allocateSlug(tx, {
      title: fields.title,
      draftId: draft.id,
      targetType,
      publishedAt: fields.publishedAt,
    });
    const metadata = parseInterviewMetadata(draft.rawPayload, assets);
    const originalAsset = assets.find((asset) => ['VIDEO', 'AUDIO'].includes(asset.type));
    const interview = await tx.interview.create({
      data: {
        slug,
        title: fields.title,
        summary: fields.summary,
        source: fields.sourceName,
        host: metadata.host,
        location: metadata.location,
        duration: metadata.duration,
        date: fields.publishedAt,
        mediaType: metadata.mediaType,
        originalUrl: fields.originalUrl,
        originalMediaId: originalAsset?.promotedMediaId,
        embedUrl: metadata.embedUrl,
        coverImageId: coverAsset?.promotedMediaId,
        isVisible: true,
        gallery: mediaIds.length ? { connect: mediaIds.map((id) => ({ id })) } : undefined,
        tags: tags.length ? { connectOrCreate: tags } : undefined,
      },
    });
    return { targetId: interview.id, targetType };
  }

  throw new PublicationValidationError('Unsupported publication target');
}

async function completePublication(
  draftId: string,
  publicationId: string,
  claimedVersion: number,
): Promise<PublicationResult> {
  return prisma.$transaction(async (tx) => {
    const draft = await tx.ingestionDraft.findUnique({
      where: { id: draftId },
      include: { publication: true, assets: true },
    });
    if (!draft || !draft.publication || draft.publication.id !== publicationId) {
      throw new PublicationConflictError('Publication claim no longer exists');
    }
    if (
      draft.version !== claimedVersion ||
      draft.status !== IngestionDraftStatus.PUBLISHING ||
      draft.publication.status !== IngestionPublicationStatus.PUBLISHING
    ) {
      throw new PublicationConflictError('Publication claim is no longer active');
    }

    const formal = await createFormalContent(tx, draft);
    const sourceType = contentSourceType(formal.targetType);
    const suggestions = parseRelationSuggestions(
      draft.editorRelatedContent ?? draft.aiRelatedContent,
    );
    await createValidatedRelations(tx, sourceType, formal.targetId, suggestions);

    if (draft.includeInTimeline) {
      const fields = resolveDraftFields(draft);
      await tx.timelineEvent.create({
        data: {
          date: fields.publishedAt,
          title: fields.title,
          description: fields.summary,
          relatedType: sourceType,
          relatedId: formal.targetId,
          isVisible: true,
        },
      });
    }

    const targetData =
      formal.targetType === PUBLICATION_TARGETS.NEWS_ARTICLE
        ? { newsArticleId: formal.targetId }
        : formal.targetType === PUBLICATION_TARGETS.SOCIAL_POST
          ? { socialPostId: formal.targetId }
          : { interviewId: formal.targetId };
    const completedAt = new Date();
    await tx.ingestionPublication.update({
      where: { id: publicationId },
      data: {
        ...targetData,
        status: IngestionPublicationStatus.PUBLISHED,
        completedAt,
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });
    const updated = await tx.ingestionDraft.updateMany({
      where: {
        id: draftId,
        version: claimedVersion,
        status: IngestionDraftStatus.PUBLISHING,
      },
      data: {
        status: IngestionDraftStatus.PUBLISHED,
        publishedAt: completedAt,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new PublicationConflictError('Draft completion conflict');

    await tx.ingestionAudit.create({
      data: {
        draftId,
        actorType: IngestionActorType.ADMIN,
        actorUserId: draft.publication.requestedById,
        action: IngestionAuditAction.PUBLISHED,
        fromStatus: IngestionDraftStatus.PUBLISHING,
        toStatus: IngestionDraftStatus.PUBLISHED,
        draftVersion: claimedVersion + 1,
        metadata: {
          publicationId,
          targetType: formal.targetType,
          targetId: formal.targetId,
        },
      },
    });

    return {
      publicationId,
      draftId,
      targetType: formal.targetType,
      targetId: formal.targetId,
      status: 'PUBLISHED',
      idempotent: false,
    };
  }, TRANSACTION_OPTIONS);
}

async function markPublicationFailed(
  draftId: string,
  publicationId: string,
  claimedVersion: number,
  error: unknown,
) {
  const message = error instanceof Error ? error.message.slice(0, 2_000) : 'Unknown publish error';
  await prisma.$transaction(async (tx) => {
    const failedAt = new Date();
    await tx.ingestionPublication.updateMany({
      where: { id: publicationId, status: IngestionPublicationStatus.PUBLISHING },
      data: {
        status: IngestionPublicationStatus.FAILED,
        lastErrorCode: error instanceof PublicationConflictError ? error.code : 'PUBLISH_FAILED',
        lastErrorMessage: message,
        lastFailedAt: failedAt,
      },
    });
    const updated = await tx.ingestionDraft.updateMany({
      where: {
        id: draftId,
        version: claimedVersion,
        status: IngestionDraftStatus.PUBLISHING,
      },
      data: {
        status: IngestionDraftStatus.PUBLISH_FAILED,
        version: { increment: 1 },
      },
    });
    if (updated.count === 1) {
      await tx.ingestionAudit.create({
        data: {
          draftId,
          actorType: IngestionActorType.SYSTEM,
          action: IngestionAuditAction.PUBLISH_FAILED,
          fromStatus: IngestionDraftStatus.PUBLISHING,
          toStatus: IngestionDraftStatus.PUBLISH_FAILED,
          draftVersion: claimedVersion + 1,
          metadata: { publicationId, error: message },
        },
      });
    }
  }, TRANSACTION_OPTIONS);
}

export async function publishDraft(
  draftId: string,
  adminId: string,
  expectedVersion: number,
): Promise<PublicationResult> {
  assertExpectedVersion(expectedVersion);
  const publishVersion = await recoverStalePublication(draftId, expectedVersion);
  const claim = await claimPublication(prisma, draftId, adminId, publishVersion);
  if (claim.published) return claim.published;

  try {
    return await completePublication(draftId, claim.publicationId, claim.claimedVersion);
  } catch (error) {
    let compensationError: unknown;
    try {
      await markPublicationFailed(draftId, claim.publicationId, claim.claimedVersion, error);
      await notifyActiveAdmins({
        type: AdminNotificationType.PUBLISH_FAILURE,
        severity: AdminNotificationSeverity.CRITICAL,
        title: '资讯发布失败',
        message: error instanceof Error ? error.message.slice(0, 2_000) : '未知发布错误',
        dedupeKey: `publish-failure:${claim.publicationId}:${claim.claimedVersion}`,
        draftId,
        publicationId: claim.publicationId,
        actionUrl: `/admin/review/${draftId}`,
      }).catch((notificationError) => {
        console.error('Failed to create publication failure notification:', notificationError);
      });
    } catch (failedCompensation) {
      compensationError = failedCompensation;
    }
    throw new PublicationFailedError('Draft publication failed', {
      cause: error,
      compensationError,
    });
  }
}
