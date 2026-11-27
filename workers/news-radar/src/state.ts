import { RadarDatabase } from '#src/database';

export interface SourceState<T = Record<string, unknown>> {
  sourceKey: string;
  sourceName: string;
  status: string;
  checkpoint: string | null;
  etag: string | null;
  lastModified: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  failureCount: number;
  metadata: T;
  updatedAt: string;
}

interface SourceStateRow {
  source_key: string;
  source_name: string;
  status: string;
  checkpoint: string | null;
  etag: string | null;
  last_modified: string | null;
  last_success_at: string | null;
  last_failure_at: string | null;
  failure_count: number;
  metadata_json: string;
  updated_at: string;
}

function mapSource<T>(row: SourceStateRow): SourceState<T> {
  return {
    sourceKey: row.source_key,
    sourceName: row.source_name,
    status: row.status,
    checkpoint: row.checkpoint,
    etag: row.etag,
    lastModified: row.last_modified,
    lastSuccessAt: row.last_success_at,
    lastFailureAt: row.last_failure_at,
    failureCount: row.failure_count,
    metadata: JSON.parse(row.metadata_json) as T,
    updatedAt: row.updated_at,
  };
}

export class StateStore {
  private readonly database: RadarDatabase;

  constructor(database: RadarDatabase) {
    this.database = database;
  }

  setCheckpoint(namespace: string, key: string, value: unknown, now = new Date()): void {
    this.database.connection
      .prepare(
        `INSERT INTO checkpoint (namespace, checkpoint_key, value_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(namespace, checkpoint_key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .run(namespace, key, JSON.stringify(value), now.toISOString());
  }

  getCheckpoint<T>(namespace: string, key: string): T | null {
    const row = this.database.connection
      .prepare('SELECT value_json FROM checkpoint WHERE namespace = ? AND checkpoint_key = ?')
      .get(namespace, key) as { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as T) : null;
  }

  getSource<T = Record<string, unknown>>(sourceKey: string): SourceState<T> | null {
    const row = this.database.connection
      .prepare('SELECT * FROM source_state WHERE source_key = ?')
      .get(sourceKey) as SourceStateRow | undefined;
    return row ? mapSource<T>(row) : null;
  }

  listSources<T = Record<string, unknown>>(): SourceState<T>[] {
    const rows = this.database.connection
      .prepare('SELECT * FROM source_state ORDER BY source_key')
      .all() as SourceStateRow[];
    return rows.map((row) => mapSource<T>(row));
  }

  upsertSource(input: {
    sourceKey: string;
    sourceName: string;
    status?: string;
    checkpoint?: string;
    etag?: string;
    lastModified?: string;
    metadata?: unknown;
  }): void {
    this.database.connection
      .prepare(
        `INSERT INTO source_state (
          source_key, source_name, status, checkpoint, etag, last_modified, metadata_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_key) DO UPDATE SET
          source_name = excluded.source_name,
          status = excluded.status,
          checkpoint = COALESCE(excluded.checkpoint, source_state.checkpoint),
          etag = COALESCE(excluded.etag, source_state.etag),
          last_modified = COALESCE(excluded.last_modified, source_state.last_modified),
          metadata_json = excluded.metadata_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.sourceKey,
        input.sourceName,
        input.status ?? 'ACTIVE',
        input.checkpoint ?? null,
        input.etag ?? null,
        input.lastModified ?? null,
        JSON.stringify(input.metadata ?? {}),
        new Date().toISOString(),
      );
  }

  markSourceResult(sourceKey: string, success: boolean, now = new Date()): void {
    const timestamp = now.toISOString();
    const result = success
      ? this.database.connection
          .prepare(
            `UPDATE source_state SET last_success_at = ?, failure_count = 0, updated_at = ?
             WHERE source_key = ?`,
          )
          .run(timestamp, timestamp, sourceKey)
      : this.database.connection
          .prepare(
            `UPDATE source_state SET last_failure_at = ?, failure_count = failure_count + 1, updated_at = ?
             WHERE source_key = ?`,
          )
          .run(timestamp, timestamp, sourceKey);
    if (Number(result.changes) !== 1) throw new Error(`Unknown source: ${sourceKey}`);
  }

  updateSource(input: {
    sourceKey: string;
    sourceName?: string;
    status?: string;
    checkpoint?: string | null;
    etag?: string | null;
    lastModified?: string | null;
    metadata?: unknown;
    outcome?: 'SUCCESS' | 'FAILURE' | 'UNCHANGED';
    now?: Date;
  }): void {
    const existing = this.getSource(input.sourceKey);
    if (!existing) throw new Error(`Unknown source: ${input.sourceKey}`);
    const now = input.now ?? new Date();
    const timestamp = now.toISOString();
    const successAt = input.outcome === 'SUCCESS' ? timestamp : existing.lastSuccessAt;
    const failureAt = input.outcome === 'FAILURE' ? timestamp : existing.lastFailureAt;
    const failureCount =
      input.outcome === 'SUCCESS'
        ? 0
        : input.outcome === 'FAILURE'
          ? existing.failureCount + 1
          : existing.failureCount;
    this.database.connection
      .prepare(
        `UPDATE source_state SET
          source_name = ?, status = ?, checkpoint = ?, etag = ?, last_modified = ?,
          last_success_at = ?, last_failure_at = ?, failure_count = ?, metadata_json = ?,
          updated_at = ?
         WHERE source_key = ?`,
      )
      .run(
        input.sourceName ?? existing.sourceName,
        input.status ?? existing.status,
        input.checkpoint === undefined ? existing.checkpoint : input.checkpoint,
        input.etag === undefined ? existing.etag : input.etag,
        input.lastModified === undefined ? existing.lastModified : input.lastModified,
        successAt,
        failureAt,
        failureCount,
        JSON.stringify(input.metadata ?? existing.metadata),
        timestamp,
        input.sourceKey,
      );
  }
}
