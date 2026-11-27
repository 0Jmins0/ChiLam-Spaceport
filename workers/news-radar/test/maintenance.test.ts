import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { RadarConfig } from '#src/config';
import { RadarDatabase } from '#src/database';
import {
  applyCleanup,
  checkDatabase,
  createBackup,
  planCleanup,
  readMaintenanceHealth,
  verifyBackup,
} from '#src/maintenance';
import { JobQueue } from '#src/queue';

function maintenance(directory: string): RadarConfig['maintenance'] {
  return {
    backupDirectory: join(directory, 'backups'),
    successfulQueueRetentionDays: 7,
    metricsRetentionDays: 7,
    deadLetterRetentionDays: 14,
    backupRetentionDays: 7,
    backupOverdueHours: 48,
    minimumFreeDiskMb: 2_048,
    pendingAgeWarningSeconds: 3_600,
  };
}

test('creates an online backup, verifies SQLite and SHA-256, and removes partial files', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-maintenance-'));
  const config = maintenance(directory);
  const database = new RadarDatabase(join(directory, 'live.sqlite'));
  try {
    database.migrate();
    database.connection.exec(
      "INSERT INTO checkpoint VALUES ('test', 'one', '{}', '2026-11-28T00:00:00.000Z')",
    );
    const checked = await checkDatabase(database, config, new Date('2026-11-28T01:00:00.000Z'));
    assert.equal(checked.ok, true);
    const result = await createBackup(database, config, new Date('2026-11-28T02:00:00.000Z'));
    assert.equal(existsSync(join(config.backupDirectory, result.databaseFile)), true);
    assert.equal(existsSync(join(config.backupDirectory, result.manifestFile)), true);
    assert.equal(
      readdirSync(config.backupDirectory).some((name) => name.endsWith('.partial')),
      false,
    );
    const verified = await verifyBackup(
      config,
      result.manifestFile,
      new Date('2026-11-28T02:05:00.000Z'),
    );
    assert.equal(verified.sha256, result.sha256);
    assert.equal(verified.userVersion, 1);
    const health = await readMaintenanceHealth(config, new Date('2026-11-28T02:06:00.000Z'));
    assert.equal(health.status, 'healthy');
    assert.equal(health.databaseCheck, 'ok');
    assert.equal(health.backup, 'ok');
    assert.doesNotMatch(JSON.stringify(health), /live\.sqlite|news-radar-maintenance/i);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects a backup whose bytes no longer match its manifest', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-maintenance-'));
  const config = maintenance(directory);
  const database = new RadarDatabase(join(directory, 'live.sqlite'));
  try {
    database.migrate();
    const result = await createBackup(database, config, new Date('2026-11-28T02:00:00.000Z'));
    appendFileSync(join(config.backupDirectory, result.databaseFile), 'tampered', 'utf8');
    await assert.rejects(() => verifyBackup(config, result.manifestFile), /size does not match/);
    const health = await readMaintenanceHealth(config);
    assert.equal(health.backup, 'failed');
    assert.equal(health.status, 'degraded');
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('plans cleanup without deleting and applies only allowed retained history', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-maintenance-'));
  const config = maintenance(directory);
  const database = new RadarDatabase(join(directory, 'live.sqlite'));
  try {
    database.migrate();
    const queue = new JobQueue(database);
    const old = new Date('2026-11-01T00:00:00.000Z');
    const applyAt = new Date('2026-11-28T00:00:00.000Z');
    const succeededId = queue.enqueue('fetch_job', { kind: 'old', payload: {} }, old);
    queue.claim('fetch_job', 'worker', old);
    queue.complete('fetch_job', succeededId, 'worker', undefined, old);
    const pendingId = queue.enqueue('ai_job', { kind: 'keep', payload: {} }, old);
    database.connection
      .prepare(
        "INSERT INTO run_metric (name, value, labels_json, recorded_at) VALUES ('old', 1, '{}', ?)",
      )
      .run(old.toISOString());
    database.connection
      .prepare(
        "INSERT INTO dead_letter (queue_name, job_id, kind, payload_json, error, attempts, failed_at) VALUES ('fetch_job', 'old-dead', 'old', '{}', 'failed', 1, ?)",
      )
      .run(old.toISOString());
    const assetCache = join(directory, 'cache', 'private-assets', 'keep.bin');
    mkdirSync(join(directory, 'cache', 'private-assets'), { recursive: true });
    writeFileSync(assetCache, 'keep', { encoding: 'utf8', flag: 'w' });

    const oldBackup = await createBackup(database, config, new Date('2026-11-01T01:00:00.000Z'));
    const recentBackup = await createBackup(database, config, new Date('2026-11-27T01:00:00.000Z'));
    const plan = await planCleanup(database, config, applyAt);
    assert.equal(plan.successfulQueueRows.fetch_job, 1);
    assert.equal(plan.metricRows, 1);
    assert.equal(plan.deadLetterRows, 1);
    assert.deepEqual(
      plan.backupFiles.sort(),
      [oldBackup.databaseFile, oldBackup.manifestFile].sort(),
    );
    assert.equal(
      (
        database.connection.prepare('SELECT COUNT(*) AS count FROM fetch_job').get() as {
          count: number;
        }
      ).count,
      1,
    );
    assert.equal(existsSync(join(config.backupDirectory, oldBackup.databaseFile)), true);

    const result = await applyCleanup(database, config, true, applyAt);
    assert.equal(result.totalRows, 3);
    assert.equal(
      (
        database.connection.prepare('SELECT COUNT(*) AS count FROM fetch_job').get() as {
          count: number;
        }
      ).count,
      0,
    );
    assert.equal(
      (
        database.connection
          .prepare('SELECT COUNT(*) AS count FROM ai_job WHERE id = ?')
          .get(pendingId) as { count: number }
      ).count,
      1,
    );
    assert.equal(existsSync(join(config.backupDirectory, oldBackup.databaseFile)), false);
    assert.equal(existsSync(join(config.backupDirectory, recentBackup.databaseFile)), true);
    assert.equal(existsSync(assetCache), true);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
