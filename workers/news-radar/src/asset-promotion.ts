import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

import type { AgentClient } from '#src/agent-client';
import {
  ASSET_ACQUISITION_JOB_KIND,
  AssetAcquisitionProcessor,
  parseAssetAcquisitionCommand,
  stableAssetIdempotencyKey,
  type AssetAcquisitionCommand,
  type AssetAcquisitionJobPayload,
} from '#src/asset-acquisition';
import type { RadarConfig } from '#src/config';
import { PresignedUploader } from '#src/presigned-upload';
import { JobQueue } from '#src/queue';
import { openVerifiedCandidate, validateCacheRoot } from '#src/secure-cache';
import type { QueueJob } from '#src/types';

export const ASSET_PROMOTION_JOB_KIND = 'promote_asset';

export interface AssetPromotionCommand {
  commandId: string;
  type: 'PROMOTE_ASSET';
  assetId: string;
  draftId: string;
  localCacheKey: string;
  objectKey: string;
  expected: {
    sha256: string;
    mimeType: string;
    fileSize: number;
  };
  upload: {
    key: string;
    uploadUrl: string;
    requiredHeaders: Record<string, string>;
  };
  leaseExpiresAt: string;
}

interface CommandPollResponse {
  data: {
    requestId: string;
    command: AssetPromotionCommand | AssetAcquisitionCommand | null;
  };
}

interface AssetPromotionJobPayload {
  command: AssetPromotionCommand;
  successIdempotencyKey: string;
  failureIdempotencyKey: string;
}

type PromotionAgent = Pick<AgentClient, 'pollCommands' | 'completeAsset'>;
type PromotionUploader = Pick<PresignedUploader, 'upload'>;
type AcquisitionProcessor = Pick<AssetAcquisitionProcessor, 'process'>;

const sleep = (milliseconds: number) =>
  new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds));

function requiredString(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(`Invalid promotion command ${name}`);
  }
  return value;
}

function parseCommand(value: unknown): AssetPromotionCommand {
  if (!value || typeof value !== 'object') throw new Error('Invalid promotion command');
  const command = value as Partial<AssetPromotionCommand>;
  if (command.type !== 'PROMOTE_ASSET') throw new Error('Unsupported promotion command type');
  const expected = command.expected;
  const upload = command.upload;
  if (!expected || typeof expected !== 'object' || !upload || typeof upload !== 'object') {
    throw new Error('Promotion command metadata is incomplete');
  }
  const fileSize = expected.fileSize;
  if (!Number.isSafeInteger(fileSize) || Number(fileSize) <= 0) {
    throw new Error('Invalid promotion command expected.fileSize');
  }
  const sha256 = requiredString(expected.sha256, 'expected.sha256', 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid promotion command SHA-256');
  const requiredHeaders = upload.requiredHeaders;
  if (
    !requiredHeaders ||
    typeof requiredHeaders !== 'object' ||
    Array.isArray(requiredHeaders) ||
    Object.values(requiredHeaders).some((item) => typeof item !== 'string')
  ) {
    throw new Error('Invalid promotion command upload.requiredHeaders');
  }
  const objectKey = requiredString(command.objectKey, 'objectKey', 1024);
  if (requiredString(upload.key, 'upload.key', 1024) !== objectKey) {
    throw new Error('Promotion command upload key does not match objectKey');
  }
  const leaseExpiresAt = requiredString(command.leaseExpiresAt, 'leaseExpiresAt', 100);
  if (!Number.isFinite(Date.parse(leaseExpiresAt))) {
    throw new Error('Invalid promotion command leaseExpiresAt');
  }
  const mimeType = requiredString(expected.mimeType, 'expected.mimeType', 100).toLowerCase();
  if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mimeType)) {
    throw new Error('Invalid promotion command expected.mimeType');
  }
  return {
    commandId: requiredString(command.commandId, 'commandId', 200),
    type: 'PROMOTE_ASSET',
    assetId: requiredString(command.assetId, 'assetId', 200),
    draftId: requiredString(command.draftId, 'draftId', 200),
    localCacheKey: requiredString(command.localCacheKey, 'localCacheKey', 500),
    objectKey,
    expected: {
      sha256,
      mimeType,
      fileSize: Number(fileSize),
    },
    upload: {
      key: objectKey,
      uploadUrl: requiredString(upload.uploadUrl, 'upload.uploadUrl', 4096),
      requiredHeaders: requiredHeaders as Record<string, string>,
    },
    leaseExpiresAt,
  };
}

function stablePromotionIdempotencyKey(
  outcome: 'success' | 'failure',
  command: Pick<AssetPromotionCommand, 'commandId' | 'assetId' | 'leaseExpiresAt'>,
): string {
  const digest = createHash('sha256')
    .update(`${command.commandId}\n${command.assetId}\n${command.leaseExpiresAt}\n${outcome}`)
    .digest('hex');
  return `asset-${outcome}:${digest}`;
}

export class AssetPromotionRuntime {
  private readonly config: RadarConfig['assetPromotion'];
  private readonly agent: PromotionAgent;
  private readonly queue: JobQueue;
  private readonly uploader: PromotionUploader;
  private readonly acquisition?: AcquisitionProcessor;
  private readonly cacheRoot: string;
  private stopping = false;
  private pollLoop: Promise<void> | null = null;

  constructor(
    config: RadarConfig['assetPromotion'],
    agent: PromotionAgent,
    queue: JobQueue,
    uploader: PromotionUploader = new PresignedUploader(config.uploadTimeoutMs),
    acquisition?: AcquisitionProcessor,
  ) {
    this.config = config;
    this.agent = agent;
    this.queue = queue;
    this.uploader = uploader;
    this.acquisition = acquisition;
    this.cacheRoot = resolve(config.cacheRoot);
  }

  async start(): Promise<void> {
    if (this.pollLoop) return;
    await validateCacheRoot(this.cacheRoot);
    this.stopping = false;
    this.pollLoop = this.runPollLoop();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.pollLoop;
    this.pollLoop = null;
  }

  async pollOnce(): Promise<string | null> {
    if (
      this.queue.hasActiveKind('asset_job', ASSET_PROMOTION_JOB_KIND) ||
      this.queue.hasActiveKind('asset_job', ASSET_ACQUISITION_JOB_KIND)
    ) {
      return null;
    }
    const response = await this.agent.pollCommands<CommandPollResponse>();
    if (!response?.data || response.data.command === null) return null;
    if (response.data.command.type === 'ACQUIRE_ASSET') {
      if (!this.acquisition) throw new Error('Asset acquisition processor is not configured');
      const command = parseAssetAcquisitionCommand(response.data.command);
      const result = this.queue.enqueueIfAbsent<AssetAcquisitionJobPayload>('asset_job', {
        kind: ASSET_ACQUISITION_JOB_KIND,
        sourceKey: command.draftId,
        dedupeKey: `asset-acquisition:${command.assetId}:${command.leaseExpiresAt}`,
        maxAttempts: this.config.maxAttempts,
        payload: {
          command,
          successIdempotencyKey: stableAssetIdempotencyKey('success', command),
          failureIdempotencyKey: stableAssetIdempotencyKey('failure', command),
        },
      });
      return result.inserted ? result.id : null;
    }
    const command = parseCommand(response.data.command);
    const successIdempotencyKey = stablePromotionIdempotencyKey('success', command);
    const failureIdempotencyKey = stablePromotionIdempotencyKey('failure', command);
    const result = this.queue.enqueueIfAbsent<AssetPromotionJobPayload>('asset_job', {
      kind: ASSET_PROMOTION_JOB_KIND,
      sourceKey: command.draftId,
      dedupeKey: `asset-promotion:${command.assetId}:${command.leaseExpiresAt}`,
      maxAttempts: this.config.maxAttempts,
      payload: { command, successIdempotencyKey, failureIdempotencyKey },
    });
    return result.inserted ? result.id : null;
  }

  async process(job: QueueJob): Promise<{
    assetId: string;
    objectKey?: string;
    uploaded?: boolean;
    acquired?: boolean;
    localCacheKey?: string;
  }> {
    if (job.kind === ASSET_ACQUISITION_JOB_KIND) {
      if (!this.acquisition) throw new Error('Asset acquisition processor is not configured');
      return this.acquisition.process(job);
    }
    if (job.kind !== ASSET_PROMOTION_JOB_KIND) {
      throw new Error(`Unsupported asset job kind: ${job.kind}`);
    }
    const payload = job.payload as Partial<AssetPromotionJobPayload>;
    const command = parseCommand(payload.command);
    const successIdempotencyKey = requiredString(
      payload.successIdempotencyKey,
      'successIdempotencyKey',
      200,
    );
    const failureIdempotencyKey = requiredString(
      payload.failureIdempotencyKey,
      'failureIdempotencyKey',
      200,
    );
    if (Date.parse(command.leaseExpiresAt) <= Date.now()) {
      await this.agent.completeAsset(
        command.assetId,
        {
          success: false,
          objectKey: command.objectKey,
          leaseExpiresAt: command.leaseExpiresAt,
          error: 'Promotion command lease expired before upload',
        },
        { idempotencyKey: failureIdempotencyKey },
      );
      return { assetId: command.assetId, objectKey: command.objectKey, uploaded: false };
    }
    let file: Awaited<ReturnType<typeof openVerifiedCandidate>> | null = null;
    try {
      file = await openVerifiedCandidate(this.cacheRoot, command.localCacheKey, command.expected);
      await this.uploader.upload(file, command.upload);
      await this.agent.completeAsset(
        command.assetId,
        {
          success: true,
          objectKey: command.objectKey,
          leaseExpiresAt: command.leaseExpiresAt,
        },
        { idempotencyKey: successIdempotencyKey },
      );
      return { assetId: command.assetId, objectKey: command.objectKey, uploaded: true };
    } catch (error) {
      const message = this.boundedError(error);
      if (job.attempts >= job.maxAttempts) {
        try {
          await this.agent.completeAsset(
            command.assetId,
            {
              success: false,
              objectKey: command.objectKey,
              leaseExpiresAt: command.leaseExpiresAt,
              error: message,
            },
            { idempotencyKey: failureIdempotencyKey },
          );
        } catch (reportError) {
          throw new Error(`${message}; failure report failed: ${this.boundedError(reportError)}`);
        }
      }
      throw new Error(message);
    } finally {
      if (file) await file.handle.close().catch(() => undefined);
    }
  }

  private boundedError(error: unknown): string {
    let raw = error instanceof Error ? error.message : String(error);
    if (error && typeof error === 'object' && 'code' in error) {
      const code = String((error as { code?: unknown }).code ?? '');
      if (/^(EACCES|EISDIR|ENOENT|ENOTDIR|EPERM)$/.test(code)) {
        raw = `Candidate cache access failed (${code})`;
      }
    }
    const escapedCacheRoot = this.cacheRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const sanitized = raw
      .replace(new RegExp(escapedCacheRoot, 'gi'), '<cacheRoot>')
      .replace(/[\r\n\t]+/g, ' ')
      .trim();
    return (sanitized || 'Asset promotion failed').slice(0, this.config.maxErrorLength);
  }

  private async runPollLoop(): Promise<void> {
    while (!this.stopping) {
      try {
        await this.pollOnce();
      } catch (error) {
        console.error(
          JSON.stringify({ event: 'asset_command_poll_failed', error: this.boundedError(error) }),
        );
      }
      if (!this.stopping) await sleep(this.config.pollIntervalMs);
    }
  }
}
