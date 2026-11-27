export const ACQUISITION_MAX_BYTES = 20 * 1024 * 1024;
export const ACQUISITION_ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

export const ACQUISITION_AI_CATEGORIES = [
  'EDITORIAL',
  'EVENT',
  'PORTRAIT',
  'SCREENSHOT',
  'POSTER',
  'LOGO',
  'ADVERTISEMENT',
  'OTHER',
] as const;

type AcquisitionMimeType = (typeof ACQUISITION_ALLOWED_MIME_TYPES)[number];
type AcquisitionAiCategory = (typeof ACQUISITION_AI_CATEGORIES)[number];

export interface AcquisitionAnalysisResult {
  category: AcquisitionAiCategory;
  isRelevant: boolean;
  confidence: number;
  notes: string;
  model: string;
  processedAt: string;
}

export type AcquisitionCompletionInput =
  | {
      success: false;
      leaseExpiresAt: string;
      error: string;
    }
  | {
      success: true;
      leaseExpiresAt: string;
      localCacheKey: string;
      sha256: string;
      mimeType: AcquisitionMimeType;
      fileSize: number;
      width: number;
      height: number;
      ai: AcquisitionAnalysisResult;
    };

export class AcquisitionPayloadError extends Error {}

export function acquisitionResultMatches(status: 'READY' | 'FAILED', success: boolean) {
  return (status === 'READY') === success;
}

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AcquisitionPayloadError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function assertKnownKeys(
  value: Record<string, unknown>,
  allowedKeys: readonly string[],
  label: string,
) {
  const allowed = new Set(allowedKeys);
  const unknown = Object.keys(value).find((key) => !allowed.has(key));
  if (unknown) throw new AcquisitionPayloadError(`${label}.${unknown} is not allowed`);
}

function requiredString(value: unknown, label: string, maxLength: number) {
  if (typeof value !== 'string') throw new AcquisitionPayloadError(`${label} is required`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw new AcquisitionPayloadError(`${label} is invalid`);
  }
  return trimmed;
}

function boundedString(value: unknown, label: string, maxLength: number) {
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new AcquisitionPayloadError(`${label} is invalid`);
  }
  return value;
}

function isoDateTime(value: unknown, label: string) {
  const text = requiredString(value, label, 64);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
    throw new AcquisitionPayloadError(`${label} must be an ISO date-time`);
  }
  if (!Number.isFinite(Date.parse(text))) {
    throw new AcquisitionPayloadError(`${label} must be an ISO date-time`);
  }
  return text;
}

function integerInRange(value: unknown, label: string, min: number, max: number) {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new AcquisitionPayloadError(`${label} is out of range`);
  }
  return value as number;
}

export function isOpaqueLocalCacheKey(value: string) {
  const segments = value.split('/');
  return (
    value.length <= 500 &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    !value.includes(':') &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) &&
    segments.every((segment) => segment && segment !== '.' && segment !== '..')
  );
}

export function parseAcquisitionCompletion(value: unknown): AcquisitionCompletionInput {
  const input = objectValue(value, 'payload');
  if (typeof input.success !== 'boolean') {
    throw new AcquisitionPayloadError('success must be a boolean');
  }
  assertKnownKeys(
    input,
    input.success
      ? [
          'success',
          'leaseExpiresAt',
          'localCacheKey',
          'sha256',
          'mimeType',
          'fileSize',
          'width',
          'height',
          'ai',
        ]
      : ['success', 'leaseExpiresAt', 'error'],
    'payload',
  );
  const leaseExpiresAt = isoDateTime(input.leaseExpiresAt, 'leaseExpiresAt');
  if (!input.success) {
    return {
      success: false,
      leaseExpiresAt,
      error: requiredString(input.error, 'error', 2_000),
    };
  }

  const localCacheKey = requiredString(input.localCacheKey, 'localCacheKey', 500);
  if (!isOpaqueLocalCacheKey(localCacheKey)) {
    throw new AcquisitionPayloadError('localCacheKey must be an opaque relative cache key');
  }
  const sha256 = requiredString(input.sha256, 'sha256', 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw new AcquisitionPayloadError('sha256 must be a 64 character hex digest');
  }
  if (
    typeof input.mimeType !== 'string' ||
    !ACQUISITION_ALLOWED_MIME_TYPES.includes(input.mimeType as AcquisitionMimeType)
  ) {
    throw new AcquisitionPayloadError('mimeType is not allowed');
  }
  const ai = objectValue(input.ai, 'ai');
  assertKnownKeys(
    ai,
    ['category', 'isRelevant', 'confidence', 'notes', 'model', 'processedAt'],
    'ai',
  );
  if (
    typeof ai.category !== 'string' ||
    !ACQUISITION_AI_CATEGORIES.includes(ai.category as AcquisitionAiCategory)
  ) {
    throw new AcquisitionPayloadError('ai.category is invalid');
  }
  if (typeof ai.isRelevant !== 'boolean') {
    throw new AcquisitionPayloadError('ai.isRelevant must be a boolean');
  }
  if (
    typeof ai.confidence !== 'number' ||
    !Number.isFinite(ai.confidence) ||
    ai.confidence < 0 ||
    ai.confidence > 1
  ) {
    throw new AcquisitionPayloadError('ai.confidence is out of range');
  }

  return {
    success: true,
    leaseExpiresAt,
    localCacheKey,
    sha256,
    mimeType: input.mimeType as AcquisitionMimeType,
    fileSize: integerInRange(input.fileSize, 'fileSize', 1, ACQUISITION_MAX_BYTES),
    width: integerInRange(input.width, 'width', 1, 50_000),
    height: integerInRange(input.height, 'height', 1, 50_000),
    ai: {
      category: ai.category as AcquisitionAiCategory,
      isRelevant: ai.isRelevant,
      confidence: ai.confidence,
      notes: boundedString(ai.notes, 'ai.notes', 1_000),
      model: requiredString(ai.model, 'ai.model', 120),
      processedAt: isoDateTime(ai.processedAt, 'ai.processedAt'),
    },
  };
}
