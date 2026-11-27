import { randomUUID } from 'node:crypto';

import { RadarDatabase } from '#src/database';
import { QUEUE_NAMES } from '#src/types';
import type { EnqueueJobInput, QueueDepth, QueueJob, QueueName } from '#src/types';

interface QueueRow {
  id: string;
  kind: string;
  source_key: string | null;
  dedupe_key: string | null;
  payload_json: string;
  result_json: string | null;
  status: QueueJob['status'];
  priority: number;
  attempts: number;
  max_attempts: number;
  available_at: string;
  locked_by: string | null;
  locked_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

function assertQueueName(queue: string): asserts queue is QueueName {
  if (!QUEUE_NAMES.includes(queue as QueueName)) throw new Error(`Unsupported queue: ${queue}`);
}

function parseJson(value: string | null): unknown {
  return value === null ? null : JSON.parse(value);
}

function mapRow<T>(queue: QueueName, row: QueueRow): QueueJob<T> {
  return {
    id: row.id,
    queue,
    kind: row.kind,
    sourceKey: row.source_key,
    dedupeKey: row.dedupe_key,
    payload: parseJson(row.payload_json) as T,
    result: parseJson(row.result_json),
    status: row.status,
    priority: row.priority,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    availableAt: row.available_at,
    lockedBy: row.locked_by,
    lockedAt: row.locked_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class JobQueue {
  private readonly database: RadarDatabase;

  constructor(database: RadarDatabase) {
    this.database = database;
  }

  enqueue<T>(queue: QueueName, input: EnqueueJobInput<T>, now = new Date()): string {
    assertQueueName(queue);
    const id = input.id ?? randomUUID();
    const timestamp = now.toISOString();
    this.database.connection
      .prepare(
        `INSERT INTO ${queue} (
          id, kind, source_key, dedupe_key, payload_json, status, priority,
          attempts, max_attempts, available_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, 0, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.kind,
        input.sourceKey ?? null,
        input.dedupeKey ?? null,
        JSON.stringify(input.payload),
        input.priority ?? 0,
        input.maxAttempts ?? 5,
        input.availableAt ?? timestamp,
        timestamp,
        timestamp,
      );
    return id;
  }

  enqueueIfAbsent<T>(
    queue: QueueName,
    input: EnqueueJobInput<T> & { dedupeKey: string },
    now = new Date(),
  ): { id: string; inserted: boolean } {
    assertQueueName(queue);
    const id = input.id ?? randomUUID();
    const timestamp = now.toISOString();
    const result = this.database.connection
      .prepare(
        `INSERT OR IGNORE INTO ${queue} (
          id, kind, source_key, dedupe_key, payload_json, status, priority,
          attempts, max_attempts, available_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, 0, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.kind,
        input.sourceKey ?? null,
        input.dedupeKey,
        JSON.stringify(input.payload),
        input.priority ?? 0,
        input.maxAttempts ?? 5,
        input.availableAt ?? timestamp,
        timestamp,
        timestamp,
      );
    return { id, inserted: Number(result.changes) === 1 };
  }

  hasActive(queue: QueueName, kind: string, sourceKey: string): boolean {
    assertQueueName(queue);
    const row = this.database.connection
      .prepare(
        `SELECT 1 FROM ${queue}
         WHERE kind = ? AND source_key = ? AND status IN ('PENDING', 'RUNNING', 'RETRY')
         LIMIT 1`,
      )
      .get(kind, sourceKey);
    return row !== undefined;
  }

  hasActiveKind(queue: QueueName, kind: string): boolean {
    assertQueueName(queue);
    const row = this.database.connection
      .prepare(
        `SELECT 1 FROM ${queue}
         WHERE kind = ? AND status IN ('PENDING', 'RUNNING', 'RETRY')
         LIMIT 1`,
      )
      .get(kind);
    return row !== undefined;
  }

  claim<T>(queue: QueueName, workerId: string, now = new Date()): QueueJob<T> | null {
    assertQueueName(queue);
    const timestamp = now.toISOString();
    return this.database.transaction(() => {
      const candidate = this.database.connection
        .prepare(
          `SELECT id FROM ${queue}
           WHERE status IN ('PENDING', 'RETRY') AND available_at <= ?
           ORDER BY priority DESC, created_at ASC
           LIMIT 1`,
        )
        .get(timestamp) as { id: string } | undefined;
      if (!candidate) return null;

      const update = this.database.connection
        .prepare(
          `UPDATE ${queue}
           SET status = 'RUNNING', locked_by = ?, locked_at = ?,
               attempts = attempts + 1, updated_at = ?
           WHERE id = ? AND status IN ('PENDING', 'RETRY')`,
        )
        .run(workerId, timestamp, timestamp, candidate.id);
      if (Number(update.changes) !== 1) return null;

      const row = this.database.connection
        .prepare(`SELECT * FROM ${queue} WHERE id = ?`)
        .get(candidate.id) as QueueRow;
      return mapRow<T>(queue, row);
    });
  }

  complete(
    queue: QueueName,
    jobId: string,
    workerId: string,
    result?: unknown,
    now = new Date(),
  ): void {
    assertQueueName(queue);
    const update = this.database.connection
      .prepare(
        `UPDATE ${queue}
         SET status = 'SUCCEEDED', result_json = ?, locked_by = NULL, locked_at = NULL,
             last_error = NULL, updated_at = ?
         WHERE id = ? AND status = 'RUNNING' AND locked_by = ?`,
      )
      .run(
        result === undefined ? null : JSON.stringify(result),
        now.toISOString(),
        jobId,
        workerId,
      );
    if (Number(update.changes) !== 1)
      throw new Error(`Cannot complete unowned job ${queue}/${jobId}`);
  }

  fail(
    queue: QueueName,
    jobId: string,
    workerId: string,
    error: unknown,
    retryDelayMs: number,
    now = new Date(),
  ): 'RETRY' | 'DEAD' {
    assertQueueName(queue);
    const message = error instanceof Error ? error.message : String(error);
    return this.database.transaction(() => {
      const row = this.database.connection
        .prepare(`SELECT * FROM ${queue} WHERE id = ? AND status = 'RUNNING' AND locked_by = ?`)
        .get(jobId, workerId) as QueueRow | undefined;
      if (!row) throw new Error(`Cannot fail unowned job ${queue}/${jobId}`);

      const timestamp = now.toISOString();
      if (row.attempts >= row.max_attempts) {
        this.database.connection
          .prepare(
            `INSERT INTO dead_letter (
              queue_name, job_id, kind, payload_json, error, attempts, failed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(queue, row.id, row.kind, row.payload_json, message, row.attempts, timestamp);
        this.database.connection
          .prepare(
            `UPDATE ${queue}
             SET status = 'DEAD', locked_by = NULL, locked_at = NULL,
                 last_error = ?, updated_at = ? WHERE id = ?`,
          )
          .run(message, timestamp, jobId);
        return 'DEAD';
      }

      const availableAt = new Date(now.getTime() + Math.max(0, retryDelayMs)).toISOString();
      this.database.connection
        .prepare(
          `UPDATE ${queue}
           SET status = 'RETRY', available_at = ?, locked_by = NULL, locked_at = NULL,
               last_error = ?, updated_at = ? WHERE id = ?`,
        )
        .run(availableAt, message, timestamp, jobId);
      return 'RETRY';
    });
  }

  recoverStale(queue: QueueName, leaseTimeoutMs: number, now = new Date()): number {
    assertQueueName(queue);
    const staleBefore = new Date(now.getTime() - leaseTimeoutMs).toISOString();
    const result = this.database.connection
      .prepare(
        `UPDATE ${queue}
         SET status = 'RETRY', available_at = ?, locked_by = NULL, locked_at = NULL,
             last_error = 'Worker lease expired', updated_at = ?
         WHERE status = 'RUNNING' AND locked_at < ?`,
      )
      .run(now.toISOString(), now.toISOString(), staleBefore);
    return Number(result.changes);
  }

  depths(now = new Date()): QueueDepth[] {
    return QUEUE_NAMES.map((queue) => {
      const rows = this.database.connection
        .prepare(`SELECT status, COUNT(*) AS count FROM ${queue} GROUP BY status`)
        .all() as Array<{ status: QueueJob['status']; count: number }>;
      const count = (status: QueueJob['status']) =>
        Number(rows.find((row) => row.status === status)?.count ?? 0);
      const oldest = this.database.connection
        .prepare(
          `SELECT MIN(created_at) AS created_at FROM ${queue}
           WHERE status IN ('PENDING', 'RETRY')`,
        )
        .get() as { created_at: string | null };
      const oldestTime = oldest.created_at ? new Date(oldest.created_at).getTime() : Number.NaN;
      return {
        queue,
        pending: count('PENDING'),
        running: count('RUNNING'),
        retry: count('RETRY'),
        dead: count('DEAD'),
        oldestPendingAgeSeconds: Number.isFinite(oldestTime)
          ? Math.max(0, Math.floor((now.getTime() - oldestTime) / 1000))
          : null,
      };
    });
  }
}
