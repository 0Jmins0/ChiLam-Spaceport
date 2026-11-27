import { createHash } from 'node:crypto';

import { RadarDatabase } from '#src/database';

const TRACKING_PARAMETERS = new Set([
  'fbclid',
  'gclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'spm',
  'utm_campaign',
  'utm_content',
  'utm_medium',
  'utm_source',
  'utm_term',
]);

export function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export function normalizeUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only HTTP(S) URLs can be normalized');
  }
  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase();
  url.hash = '';
  if (
    (url.protocol === 'http:' && url.port === '80') ||
    (url.protocol === 'https:' && url.port === '443')
  ) {
    url.port = '';
  }

  const kept = [...url.searchParams.entries()]
    .filter(([key]) => !TRACKING_PARAMETERS.has(key.toLowerCase()))
    .sort(([leftKey, leftValue], [rightKey, rightValue]) =>
      leftKey === rightKey ? leftValue.localeCompare(rightValue) : leftKey.localeCompare(rightKey),
    );
  url.search = '';
  for (const [key, item] of kept) url.searchParams.append(key, item);

  url.pathname = url.pathname.replace(/\/{2,}/g, '/');
  if (url.pathname !== '/') url.pathname = url.pathname.replace(/\/$/, '');
  return url.toString();
}

export function fingerprintUrl(value: string): string {
  return sha256(normalizeUrl(value));
}

export class DedupeStore {
  private readonly database: RadarDatabase;

  constructor(database: RadarDatabase) {
    this.database = database;
  }

  record(
    kind: string,
    fingerprint: string,
    options: { sourceKey?: string; canonicalValue?: string; metadata?: unknown } = {},
    now = new Date(),
  ): { duplicate: boolean; hitCount: number } {
    return this.database.transaction(() => {
      const existing = this.database.connection
        .prepare('SELECT hit_count FROM dedupe_record WHERE kind = ? AND fingerprint = ?')
        .get(kind, fingerprint) as { hit_count: number } | undefined;
      const timestamp = now.toISOString();
      if (existing) {
        const hitCount = Number(existing.hit_count) + 1;
        this.database.connection
          .prepare(
            `UPDATE dedupe_record SET last_seen_at = ?, hit_count = ?, metadata_json = ?
             WHERE kind = ? AND fingerprint = ?`,
          )
          .run(timestamp, hitCount, JSON.stringify(options.metadata ?? {}), kind, fingerprint);
        return { duplicate: true, hitCount };
      }

      this.database.connection
        .prepare(
          `INSERT INTO dedupe_record (
            kind, fingerprint, source_key, canonical_value, first_seen_at, last_seen_at, metadata_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          kind,
          fingerprint,
          options.sourceKey ?? null,
          options.canonicalValue ?? null,
          timestamp,
          timestamp,
          JSON.stringify(options.metadata ?? {}),
        );
      return { duplicate: false, hitCount: 1 };
    });
  }
}
