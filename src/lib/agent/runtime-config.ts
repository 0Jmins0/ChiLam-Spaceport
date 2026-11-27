import { MAX_AGENT_BODY_BYTES } from './auth';
import { INGESTION_LIMITS, INGESTION_SCHEMA_VERSION } from './contracts';

export const AGENT_RUNTIME_CONFIG_VERSION = 'config-v1' as const;

export async function getAgentRuntimeConfig() {
  const { prisma } = await import('@/lib/db');
  const sources = await prisma.ingestionSource.findMany({
    where: {
      isEnabled: true,
      status: 'VERIFIED',
      method: { in: ['RSS', 'ATOM'] },
      feedUrl: { not: null },
    },
    orderBy: [{ priority: 'asc' }, { name: 'asc' }],
    select: {
      key: true,
      name: true,
      platform: true,
      method: true,
      feedUrl: true,
      keywords: true,
      priority: true,
      checkIntervalMinutes: true,
    },
  });
  return {
    schemaVersion: AGENT_RUNTIME_CONFIG_VERSION,
    ingestionSchemaVersion: INGESTION_SCHEMA_VERSION,
    timezone: 'Asia/Hong_Kong',
    paths: {
      ingest: '/api/agent/v1/ingest',
      heartbeat: '/api/agent/v1/heartbeat',
      commands: '/api/agent/v1/commands',
      assetCompleteTemplate: '/api/agent/v1/assets/{id}/complete',
    },
    intervals: {
      heartbeatSeconds: 60,
      heartbeatStaleSeconds: 300,
      commandPollSeconds: 15,
    },
    limits: {
      maxBodyBytes: MAX_AGENT_BODY_BYTES,
      maxDrafts: INGESTION_LIMITS.maxDrafts,
      maxAssets: INGESTION_LIMITS.maxAssets,
      maxAssetsPerDraft: INGESTION_LIMITS.maxAssetsPerDraft,
    },
    aiPolicy: {
      defaultProvider: 'OLLAMA',
      cloudProviderEnabled: false,
      directPublicationAllowed: false,
    },
    sources: sources.map((source) => ({
      key: source.key,
      name: source.name,
      platform: source.platform,
      method: source.method,
      feedUrl: source.feedUrl as string,
      keywords: source.keywords,
      priority: source.priority,
      checkIntervalMinutes: source.checkIntervalMinutes,
    })),
  } as const;
}
