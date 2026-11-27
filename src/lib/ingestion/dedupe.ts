import { createHash } from 'node:crypto';

const TRACKING_PARAMETERS = new Set([
  'fbclid',
  'gclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'ref',
  'source',
]);

export function normalizeIngestionUrl(value: string): string {
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('只允许规范化 HTTP(S) URL');
  }
  if (url.username || url.password) {
    throw new Error('URL 不允许包含 userinfo');
  }

  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  url.hash = '';

  if ((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443')) {
    url.port = '';
  }

  const kept = [...url.searchParams.entries()]
    .filter(([key]) => !key.toLowerCase().startsWith('utm_'))
    .filter(([key]) => !TRACKING_PARAMETERS.has(key.toLowerCase()))
    .sort(([leftKey, leftValue], [rightKey, rightValue]) =>
      leftKey === rightKey
        ? leftValue.localeCompare(rightValue)
        : leftKey.localeCompare(rightKey),
    );
  url.search = '';
  for (const [key, valuePart] of kept) url.searchParams.append(key, valuePart);

  url.pathname = url.pathname.replace(/\/{2,}/g, '/');
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/$/, '');

  return url.toString();
}

export interface DraftIdentityInput {
  sourceKey: string;
  externalContentId?: string | null;
  normalizedUrl?: string | null;
  contentHash?: string | null;
}

export function createDraftIdempotencyKey(input: DraftIdentityInput): string {
  const identity =
    input.externalContentId?.trim() || input.normalizedUrl?.trim() || input.contentHash?.trim();
  if (!input.sourceKey.trim() || !identity) {
    throw new Error('sourceKey 和至少一个稳定内容标识不能为空');
  }

  return createHash('sha256')
    .update(`ingestion-v1\n${input.sourceKey.trim()}\n${identity}`)
    .digest('hex');
}

export function sha256Text(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
