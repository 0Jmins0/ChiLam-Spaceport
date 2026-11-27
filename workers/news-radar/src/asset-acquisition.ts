import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

import type { AgentClient } from '#src/agent-client';
import { buildImageAnalysisMessages, IMAGE_ANALYSIS_SCHEMA } from '#src/ai-tasks';
import type { RadarConfig } from '#src/config';
import type { OllamaProvider, StructuredInferenceResult } from '#src/ollama';
import type { SafeHttpClient } from '#src/safe-http';
import { assertSafeHttpUrl } from '#src/safe-http';
import { cacheCandidateImage } from '#src/secure-cache';
import type { QueueJob } from '#src/types';

export const ASSET_ACQUISITION_JOB_KIND = 'acquire_asset';
export const MAX_ACQUISITION_BYTES = 20 * 1024 * 1024;

const SUPPORTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
type SupportedImageType = (typeof SUPPORTED_IMAGE_TYPES)[number];

export interface AssetAcquisitionCommand {
  commandId: string;
  type: 'ACQUIRE_ASSET';
  assetId: string;
  draftId: string;
  sourceUrl: string;
  originalPageUrl: string;
  expected: {
    maxBytes: number;
    allowedMimeTypes: SupportedImageType[];
  };
  leaseExpiresAt: string;
}

export interface AssetAcquisitionJobPayload {
  command: AssetAcquisitionCommand;
  successIdempotencyKey: string;
  failureIdempotencyKey: string;
}

interface ImageAnalysis {
  category:
    | 'EDITORIAL'
    | 'EVENT'
    | 'PORTRAIT'
    | 'SCREENSHOT'
    | 'POSTER'
    | 'LOGO'
    | 'ADVERTISEMENT'
    | 'OTHER';
  containsPerson: boolean;
  isLikelyAdvertisement: boolean;
  isLikelyLogo: boolean;
  quality: 'HIGH' | 'MEDIUM' | 'LOW';
  notes: string;
}

type AcquisitionAgent = Pick<AgentClient, 'completeAssetAcquisition'>;
type AcquisitionOllama = Pick<OllamaProvider, 'runStructured'>;
type AcquisitionHttp = Pick<SafeHttpClient, 'get'>;

function requiredString(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(`Invalid acquisition command ${name}`);
  }
  return value;
}

function safePublicUrl(value: unknown, name: string): string {
  const raw = requiredString(value, name, 4096);
  return assertSafeHttpUrl(raw).toString();
}

export function parseAssetAcquisitionCommand(value: unknown): AssetAcquisitionCommand {
  if (!value || typeof value !== 'object') throw new Error('Invalid acquisition command');
  const command = value as Partial<AssetAcquisitionCommand>;
  if (command.type !== 'ACQUIRE_ASSET') throw new Error('Unsupported acquisition command type');
  if (!command.expected || typeof command.expected !== 'object') {
    throw new Error('Acquisition command expected metadata is incomplete');
  }
  const maxBytes = command.expected.maxBytes;
  if (
    !Number.isSafeInteger(maxBytes) ||
    Number(maxBytes) <= 0 ||
    Number(maxBytes) > MAX_ACQUISITION_BYTES
  ) {
    throw new Error('Invalid acquisition command expected.maxBytes');
  }
  if (
    !Array.isArray(command.expected.allowedMimeTypes) ||
    command.expected.allowedMimeTypes.length === 0 ||
    command.expected.allowedMimeTypes.length > SUPPORTED_IMAGE_TYPES.length
  ) {
    throw new Error('Invalid acquisition command expected.allowedMimeTypes');
  }
  const allowedMimeTypes = command.expected.allowedMimeTypes.map((value) =>
    requiredString(value, 'expected.allowedMimeTypes', 100).toLowerCase(),
  );
  if (
    new Set(allowedMimeTypes).size !== allowedMimeTypes.length ||
    allowedMimeTypes.some((value) => !SUPPORTED_IMAGE_TYPES.includes(value as SupportedImageType))
  ) {
    throw new Error('Invalid acquisition command expected.allowedMimeTypes');
  }
  const leaseExpiresAt = requiredString(command.leaseExpiresAt, 'leaseExpiresAt', 100);
  if (!Number.isFinite(Date.parse(leaseExpiresAt))) {
    throw new Error('Invalid acquisition command leaseExpiresAt');
  }
  return {
    commandId: requiredString(command.commandId, 'commandId', 200),
    type: 'ACQUIRE_ASSET',
    assetId: requiredString(command.assetId, 'assetId', 200),
    draftId: requiredString(command.draftId, 'draftId', 200),
    sourceUrl: safePublicUrl(command.sourceUrl, 'sourceUrl'),
    originalPageUrl: safePublicUrl(command.originalPageUrl, 'originalPageUrl'),
    expected: {
      maxBytes: Number(maxBytes),
      allowedMimeTypes: allowedMimeTypes as SupportedImageType[],
    },
    leaseExpiresAt,
  };
}

function confidenceFor(analysis: ImageAnalysis): number {
  if (analysis.quality === 'LOW') return 0.4;
  if (analysis.quality === 'MEDIUM') return 0.65;
  return 0.85;
}

function safeAnalysisNotes(value: string): string {
  const notes = value.trim().slice(0, 1000);
  if (
    /\b(?:authorized|unauthorized|licensed|rights cleared|copyright owner|permission status)\b|(?:已获授权|未经授权|版权归属|授权状态|许可状态)/i.test(
      notes,
    )
  ) {
    return 'Image content classified; authorization was not assessed.';
  }
  return notes;
}

export function stableAssetIdempotencyKey(
  outcome: 'success' | 'failure',
  command: Pick<AssetAcquisitionCommand, 'commandId' | 'assetId' | 'leaseExpiresAt'>,
): string {
  const digest = createHash('sha256')
    .update(`${command.commandId}\n${command.assetId}\n${command.leaseExpiresAt}\n${outcome}`)
    .digest('hex');
  return `asset-acquisition-${outcome}:${digest}`;
}

export class AssetAcquisitionProcessor {
  private readonly config: RadarConfig['assetPromotion'];
  private readonly agent: AcquisitionAgent;
  private readonly http: AcquisitionHttp;
  private readonly ollama: AcquisitionOllama;
  private readonly cacheRoot: string;
  private readonly now: () => Date;

  constructor(
    config: RadarConfig['assetPromotion'],
    agent: AcquisitionAgent,
    http: AcquisitionHttp,
    ollama: AcquisitionOllama,
    now: () => Date = () => new Date(),
  ) {
    this.config = config;
    this.agent = agent;
    this.http = http;
    this.ollama = ollama;
    this.cacheRoot = resolve(config.cacheRoot);
    this.now = now;
  }

  async process(
    job: QueueJob,
  ): Promise<{ assetId: string; acquired: boolean; localCacheKey?: string }> {
    if (job.kind !== ASSET_ACQUISITION_JOB_KIND) {
      throw new Error(`Unsupported asset acquisition job kind: ${job.kind}`);
    }
    const payload = job.payload as Partial<AssetAcquisitionJobPayload>;
    const command = parseAssetAcquisitionCommand(payload.command);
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
    if (this.expired(command)) {
      await this.reportFailure(
        command,
        'Acquisition command lease expired before download',
        failureIdempotencyKey,
      );
      return { assetId: command.assetId, acquired: false };
    }

    let localCacheKey: string | undefined;
    try {
      const response = await this.http.get(command.sourceUrl, {
        accept: command.expected.allowedMimeTypes.join(', '),
        maxResponseBytes: command.expected.maxBytes,
        timeoutMs: this.config.downloadTimeoutMs,
      });
      if (response.status !== 200)
        throw new Error(`Image download returned HTTP ${response.status}`);
      if (response.body.byteLength > command.expected.maxBytes) {
        throw new Error('Image download exceeded the authorized size limit');
      }
      const cached = await cacheCandidateImage(this.cacheRoot, response.body);
      localCacheKey = cached.localCacheKey;
      if (!command.expected.allowedMimeTypes.includes(cached.mimeType)) {
        throw new Error('Downloaded image MIME type is not authorized by the command');
      }
      if (this.expired(command)) {
        await this.reportFailure(
          command,
          'Acquisition command lease expired after download',
          failureIdempotencyKey,
        );
        return { assetId: command.assetId, acquired: false, localCacheKey };
      }

      const inference = (await this.ollama.runStructured<ImageAnalysis>({
        messages: buildImageAnalysisMessages({
          pageUrl: command.originalPageUrl,
          imageBase64: Buffer.from(response.body).toString('base64'),
        }),
        schema: IMAGE_ANALYSIS_SCHEMA,
        allowFallback: false,
        temperature: 0.1,
      })) as StructuredInferenceResult<ImageAnalysis>;
      if (this.expired(command)) {
        await this.reportFailure(
          command,
          'Acquisition command lease expired during image analysis',
          failureIdempotencyKey,
        );
        return { assetId: command.assetId, acquired: false, localCacheKey };
      }
      const categoryBlocked =
        inference.data.category === 'ADVERTISEMENT' || inference.data.category === 'LOGO';
      const isRelevant =
        inference.data.containsPerson &&
        !inference.data.isLikelyAdvertisement &&
        !inference.data.isLikelyLogo &&
        !categoryBlocked;
      await this.agent.completeAssetAcquisition(
        command.assetId,
        {
          success: true,
          leaseExpiresAt: command.leaseExpiresAt,
          localCacheKey: cached.localCacheKey,
          sha256: cached.sha256,
          mimeType: cached.mimeType,
          fileSize: cached.fileSize,
          width: cached.width,
          height: cached.height,
          ai: {
            category: inference.data.category,
            isRelevant,
            confidence: confidenceFor(inference.data),
            notes: safeAnalysisNotes(inference.data.notes),
            model: inference.model.trim().slice(0, 120),
            processedAt: this.now().toISOString(),
          },
        },
        { idempotencyKey: successIdempotencyKey },
      );
      return { assetId: command.assetId, acquired: true, localCacheKey };
    } catch (error) {
      const message = this.boundedError(error);
      if (job.attempts >= job.maxAttempts || this.expired(command)) {
        await this.reportFailure(command, message, failureIdempotencyKey);
      }
      throw new Error(message);
    }
  }

  private expired(command: AssetAcquisitionCommand): boolean {
    return Date.parse(command.leaseExpiresAt) <= this.now().getTime();
  }

  private async reportFailure(
    command: AssetAcquisitionCommand,
    error: string,
    idempotencyKey: string,
  ): Promise<void> {
    await this.agent.completeAssetAcquisition(
      command.assetId,
      { success: false, leaseExpiresAt: command.leaseExpiresAt, error: this.boundedError(error) },
      { idempotencyKey },
    );
  }

  private boundedError(error: unknown): string {
    const raw = error instanceof Error ? error.message : String(error);
    const escapedCacheRoot = this.cacheRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const sanitized = raw
      .replace(new RegExp(escapedCacheRoot, 'gi'), '<cacheRoot>')
      .replace(/https?:\/\/[^\s;]+/gi, '<url>')
      .replace(/\b(?:secret|token|authorization|signature)=?[^\s,;]*/gi, '[redacted]')
      .replace(/[\r\n\t]+/g, ' ')
      .trim();
    return (sanitized || 'Asset acquisition failed').slice(0, this.config.maxErrorLength);
  }
}
