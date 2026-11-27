import {
  IngestionPriority,
  IngestionSourceMethod,
  IngestionSourceStatus,
  Prisma,
} from '@/generated/prisma/client';
import { validateExternalHttpUrl } from '@/lib/agent/ssrf';
import { normalizeIngestionUrl } from './dedupe';

export class SourceValidationError extends Error {}

export interface SourceInput {
  key?: unknown;
  name?: unknown;
  platform?: unknown;
  sourceUrl?: unknown;
  feedUrl?: unknown;
  method?: unknown;
  status?: unknown;
  priority?: unknown;
  keywords?: unknown;
  checkIntervalMinutes?: unknown;
  isEnabled?: unknown;
  isOfficial?: unknown;
}

function text(value: unknown, field: string, max: number, required = false) {
  if (value === undefined) return undefined;
  if (value === null && !required) return null;
  if (typeof value !== 'string') throw new SourceValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  if ((required && !trimmed) || trimmed.length > max)
    throw new SourceValidationError(`${field} is invalid`);
  return trimmed || null;
}

function externalUrl(value: unknown, field: string) {
  const url = text(value, field, 2048);
  if (!url) return url;
  const result = validateExternalHttpUrl(url);
  if (!result.ok) throw new SourceValidationError(`${field}: ${result.reason}`);
  return normalizeIngestionUrl(url);
}

export function buildSourceCreateInput(input: SourceInput): Prisma.IngestionSourceCreateInput {
  const key = text(input.key, 'key', 100, true) as string;
  if (!/^[a-z0-9][a-z0-9._-]{1,99}$/.test(key))
    throw new SourceValidationError('key format is invalid');
  const method = input.method as IngestionSourceMethod;
  if (!Object.values(IngestionSourceMethod).includes(method))
    throw new SourceValidationError('method is invalid');
  const priority = (input.priority || IngestionPriority.B) as IngestionPriority;
  if (!Object.values(IngestionPriority).includes(priority))
    throw new SourceValidationError('priority is invalid');
  const interval = Number(input.checkIntervalMinutes ?? 15);
  if (!Number.isInteger(interval) || interval < 5 || interval > 1440)
    throw new SourceValidationError('checkIntervalMinutes must be 5-1440');
  return {
    key,
    name: text(input.name, 'name', 200, true) as string,
    platform: text(input.platform, 'platform', 80, true) as string,
    sourceUrl: externalUrl(input.sourceUrl, 'sourceUrl'),
    normalizedSourceUrl: externalUrl(input.sourceUrl, 'sourceUrl'),
    feedUrl: externalUrl(input.feedUrl, 'feedUrl'),
    method,
    status: IngestionSourceStatus.UNVERIFIED,
    priority,
    keywords: normalizeKeywords(input.keywords),
    checkIntervalMinutes: interval,
    isEnabled: input.isEnabled === true,
    isOfficial: input.isOfficial === true,
  };
}

function normalizeKeywords(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100)
    throw new SourceValidationError('keywords are invalid');
  return [...new Set(value.map((item) => text(item, 'keyword', 100, true) as string))];
}

export function buildSourceUpdateInput(input: SourceInput): Prisma.IngestionSourceUpdateInput {
  const data: Prisma.IngestionSourceUpdateInput = {};
  if (input.name !== undefined) data.name = text(input.name, 'name', 200, true) as string;
  if (input.platform !== undefined)
    data.platform = text(input.platform, 'platform', 80, true) as string;
  if (input.sourceUrl !== undefined) {
    const url = externalUrl(input.sourceUrl, 'sourceUrl');
    data.sourceUrl = url;
    data.normalizedSourceUrl = url;
  }
  if (input.feedUrl !== undefined) data.feedUrl = externalUrl(input.feedUrl, 'feedUrl');
  if (input.method !== undefined) {
    const method = input.method as IngestionSourceMethod;
    if (!Object.values(IngestionSourceMethod).includes(method))
      throw new SourceValidationError('method is invalid');
    data.method = method;
  }
  if (input.status !== undefined) {
    const status = input.status as IngestionSourceStatus;
    if (!Object.values(IngestionSourceStatus).includes(status))
      throw new SourceValidationError('status is invalid');
    data.status = status;
    data.verifiedAt = status === IngestionSourceStatus.VERIFIED ? new Date() : null;
  }
  if (input.priority !== undefined) {
    const priority = input.priority as IngestionPriority;
    if (!Object.values(IngestionPriority).includes(priority))
      throw new SourceValidationError('priority is invalid');
    data.priority = priority;
  }
  if (input.keywords !== undefined) data.keywords = normalizeKeywords(input.keywords);
  if (input.checkIntervalMinutes !== undefined) {
    const interval = Number(input.checkIntervalMinutes);
    if (!Number.isInteger(interval) || interval < 5 || interval > 1440)
      throw new SourceValidationError('checkIntervalMinutes must be 5-1440');
    data.checkIntervalMinutes = interval;
  }
  if (input.isEnabled !== undefined) {
    if (typeof input.isEnabled !== 'boolean')
      throw new SourceValidationError('isEnabled must be boolean');
    data.isEnabled = input.isEnabled;
  }
  if (input.isOfficial !== undefined) {
    if (typeof input.isOfficial !== 'boolean')
      throw new SourceValidationError('isOfficial must be boolean');
    data.isOfficial = input.isOfficial;
  }
  if (!Object.keys(data).length) throw new SourceValidationError('No source fields to update');
  return data;
}
