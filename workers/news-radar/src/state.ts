import { RadarDatabase } from '#src/database';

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
}
