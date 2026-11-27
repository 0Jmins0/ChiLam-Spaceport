import 'server-only';

import {
  IngestionAssetStatus,
  IngestionAssetType,
  IngestionDraftStatus,
  IngestionSourceStatus,
  IngestionTargetType,
  ModerationStatus,
  ProofreadStatus,
} from '@/generated/prisma/enums';
import { prisma } from '@/lib/db';

export interface AdminDashboardData {
  metrics: {
    addedToday: number;
    pendingReview: number;
    exclusiveInterviews: number;
    candidateImages: number;
    duplicates: number;
    publishedToday: number;
  };
  pending: {
    ingestion: number;
    guestbook: number;
    sightings: number;
    fanShots: number;
    interviewProofreading: number;
  };
  channels: {
    enabled: number;
    healthy: number;
    restricted: number;
    failing: number;
    lastSuccessAt: Date | null;
    recentFailures: Array<{
      id: string;
      name: string;
      status: string;
      consecutiveFailures: number;
      lastFailureAt: Date | null;
      lastErrorMessage: string | null;
    }>;
  };
  recentDrafts: Array<{
    id: string;
    title: string;
    sourceName: string;
    targetType: string | null;
    priority: string;
    status: string;
    collectedAt: Date;
  }>;
  recentRuns: Array<{
    id: string;
    sourceName: string | null;
    status: string;
    startedAt: Date;
    createdCount: number;
    duplicateCount: number;
    failedCount: number;
  }>;
  generatedAt: Date;
}

function getHongKongDayRange(now = new Date()) {
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const start = new Date(`${date}T00:00:00+08:00`);
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
}

export async function getAdminDashboardData(): Promise<AdminDashboardData> {
  const { start, end } = getHongKongDayRange();
  const today = { gte: start, lt: end };
  const reviewStatuses = [
    IngestionDraftStatus.PENDING,
    IngestionDraftStatus.IN_REVIEW,
    IngestionDraftStatus.NEEDS_REVISION,
    IngestionDraftStatus.PUBLISH_FAILED,
  ];

  const [
    addedToday,
    pendingReview,
    exclusiveInterviews,
    candidateImages,
    duplicates,
    publishedToday,
    pendingGuestbook,
    pendingSightings,
    pendingFanShots,
    pendingInterviewProofreading,
    enabledChannels,
    healthyChannels,
    restrictedChannels,
    failingChannels,
    lastSuccessfulSource,
    recentFailures,
    recentDrafts,
    recentRuns,
  ] = await Promise.all([
    prisma.ingestionDraft.count({ where: { collectedAt: today } }),
    prisma.ingestionDraft.count({ where: { status: { in: reviewStatuses } } }),
    prisma.ingestionDraft.count({
      where: {
        aiIsExclusive: true,
        targetType: IngestionTargetType.INTERVIEW,
        status: { not: IngestionDraftStatus.REJECTED },
      },
    }),
    prisma.ingestionAsset.count({
      where: {
        type: IngestionAssetType.IMAGE,
        status: { in: [IngestionAssetStatus.PENDING, IngestionAssetStatus.APPROVED] },
      },
    }),
    prisma.ingestionDraft.count({ where: { duplicateOfId: { not: null } } }),
    prisma.ingestionDraft.count({
      where: { status: IngestionDraftStatus.PUBLISHED, publishedAt: today },
    }),
    prisma.guestbook.count({ where: { status: ModerationStatus.PENDING } }),
    prisma.sighting.count({ where: { status: ModerationStatus.PENDING } }),
    prisma.fanShot.count({ where: { status: ModerationStatus.PENDING } }),
    prisma.interview.count({ where: { proofreadStatus: ProofreadStatus.PENDING } }),
    prisma.ingestionSource.count({ where: { isEnabled: true } }),
    prisma.ingestionSource.count({
      where: {
        isEnabled: true,
        status: IngestionSourceStatus.VERIFIED,
        consecutiveFailures: 0,
      },
    }),
    prisma.ingestionSource.count({
      where: { isEnabled: true, status: IngestionSourceStatus.ACCESS_RESTRICTED },
    }),
    prisma.ingestionSource.count({ where: { isEnabled: true, consecutiveFailures: { gt: 0 } } }),
    prisma.ingestionSource.findFirst({
      where: { lastSuccessAt: { not: null } },
      orderBy: { lastSuccessAt: 'desc' },
      select: { lastSuccessAt: true },
    }),
    prisma.ingestionSource.findMany({
      where: {
        isEnabled: true,
        OR: [
          { consecutiveFailures: { gt: 0 } },
          { status: IngestionSourceStatus.ACCESS_RESTRICTED },
        ],
      },
      orderBy: [{ lastFailureAt: 'desc' }, { updatedAt: 'desc' }],
      take: 5,
      select: {
        id: true,
        name: true,
        status: true,
        consecutiveFailures: true,
        lastFailureAt: true,
        lastErrorMessage: true,
      },
    }),
    prisma.ingestionDraft.findMany({
      orderBy: { collectedAt: 'desc' },
      take: 8,
      select: {
        id: true,
        originalTitle: true,
        editorTitle: true,
        aiTitle: true,
        originalSourceName: true,
        targetType: true,
        aiTargetType: true,
        priority: true,
        status: true,
        collectedAt: true,
      },
    }),
    prisma.ingestionRun.findMany({
      orderBy: { startedAt: 'desc' },
      take: 5,
      select: {
        id: true,
        status: true,
        startedAt: true,
        createdCount: true,
        duplicateCount: true,
        failedCount: true,
        source: { select: { name: true } },
      },
    }),
  ]);

  return {
    metrics: {
      addedToday,
      pendingReview,
      exclusiveInterviews,
      candidateImages,
      duplicates,
      publishedToday,
    },
    pending: {
      ingestion: pendingReview,
      guestbook: pendingGuestbook,
      sightings: pendingSightings,
      fanShots: pendingFanShots,
      interviewProofreading: pendingInterviewProofreading,
    },
    channels: {
      enabled: enabledChannels,
      healthy: healthyChannels,
      restricted: restrictedChannels,
      failing: failingChannels,
      lastSuccessAt: lastSuccessfulSource?.lastSuccessAt || null,
      recentFailures,
    },
    recentDrafts: recentDrafts.map((draft) => ({
      id: draft.id,
      title: draft.editorTitle || draft.aiTitle || draft.originalTitle,
      sourceName: draft.originalSourceName,
      targetType: draft.targetType || draft.aiTargetType,
      priority: draft.priority,
      status: draft.status,
      collectedAt: draft.collectedAt,
    })),
    recentRuns: recentRuns.map((run) => ({
      id: run.id,
      sourceName: run.source?.name || null,
      status: run.status,
      startedAt: run.startedAt,
      createdCount: run.createdCount,
      duplicateCount: run.duplicateCount,
      failedCount: run.failedCount,
    })),
    generatedAt: new Date(),
  };
}
