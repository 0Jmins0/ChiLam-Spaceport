import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

import type { RadarConfig } from '#src/config';
import { RadarDatabase } from '#src/database';
import { SCHEMA_VERSION } from '#src/schema';
import { QUEUE_NAMES } from '#src/types';

const STATUS_FILE = 'maintenance-status.json';
const MANIFEST_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

type MaintenanceConfig = RadarConfig['maintenance'];

export interface DatabaseCheckResult {
  ok: boolean;
  checkedAt: string;
  integrity: 'ok' | 'failed';
  foreignKeyViolations: number;
  userVersion: number;
}

export interface BackupManifest {
  manifestVersion: 1;
  createdAt: string;
  databaseFile: string;
  sizeBytes: number;
  sha256: string;
  userVersion: number;
}

export interface BackupResult {
  databaseFile: string;
  manifestFile: string;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  userVersion: number;
}

export interface CleanupPlan {
  generatedAt: string;
  cutoffs: {
    successfulQueues: string;
    metrics: string;
    deadLetters: string;
    backups: string;
  };
  successfulQueueRows: Record<(typeof QUEUE_NAMES)[number], number>;
  metricRows: number;
  deadLetterRows: number;
  backupFiles: string[];
  totalRows: number;
}

export interface CleanupResult extends CleanupPlan {
  applied: true;
  appliedAt: string;
}

interface MaintenanceState {
  version: 1;
  updatedAt: string;
  databaseCheck?: DatabaseCheckResult;
  backup?: {
    status: 'ok' | 'failed';
    completedAt: string | null;
    verifiedAt: string | null;
    databaseFile: string | null;
  };
  cleanup?: {
    status: 'planned' | 'applied' | 'failed';
    plannedAt: string | null;
    appliedAt: string | null;
    deletedRows: number;
    deletedBackups: number;
  };
}

export interface MaintenanceHealth {
  status: 'healthy' | 'degraded' | 'unknown';
  databaseCheck: 'ok' | 'failed' | 'unknown';
  lastDatabaseCheckAt: string | null;
  backup: 'ok' | 'failed' | 'overdue' | 'unknown';
  lastBackupAt: string | null;
  lastBackupVerifiedAt: string | null;
  cleanup: 'planned' | 'applied' | 'failed' | 'unknown';
  lastCleanupAt: string | null;
}

function backupDirectory(config: MaintenanceConfig): string {
  return resolve(config.backupDirectory);
}

function statePath(config: MaintenanceConfig): string {
  return join(backupDirectory(config), STATUS_FILE);
}

function firstColumn(row: unknown): string {
  if (!row || typeof row !== 'object') return '';
  return String(Object.values(row)[0] ?? '');
}

function userVersion(connection: DatabaseSync): number {
  const row = connection.prepare('PRAGMA user_version').get();
  return Number(firstColumn(row));
}

function checkConnection(
  connection: DatabaseSync,
  expectedVersion?: number,
): Omit<DatabaseCheckResult, 'checkedAt'> {
  const integrityRows = connection.prepare('PRAGMA integrity_check').all();
  const integrityOk =
    integrityRows.length === 1 && firstColumn(integrityRows[0]).toLowerCase() === 'ok';
  const foreignKeyViolations = connection.prepare('PRAGMA foreign_key_check').all().length;
  const version = userVersion(connection);
  const versionOk = expectedVersion === undefined || version === expectedVersion;
  return {
    ok: integrityOk && foreignKeyViolations === 0 && versionOk,
    integrity: integrityOk ? 'ok' : 'failed',
    foreignKeyViolations,
    userVersion: version,
  };
}

function verifyDatabaseFile(path: string, expectedVersion?: number): DatabaseCheckResult {
  const connection = new DatabaseSync(path, { readOnly: true });
  try {
    connection.exec('PRAGMA query_only = ON;');
    return { ...checkConnection(connection, expectedVersion), checkedAt: new Date().toISOString() };
  } finally {
    connection.close();
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', resolvePromise);
  });
  return hash.digest('hex');
}

function parseManifest(value: unknown): BackupManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Backup manifest must be an object');
  }
  const manifest = value as Record<string, unknown>;
  const databaseFile = String(manifest.databaseFile ?? '');
  const createdAt = String(manifest.createdAt ?? '');
  const sha256 = String(manifest.sha256 ?? '');
  const sizeBytes = Number(manifest.sizeBytes);
  const version = Number(manifest.userVersion);
  if (manifest.manifestVersion !== MANIFEST_VERSION)
    throw new Error('Unsupported manifest version');
  if (basename(databaseFile) !== databaseFile || !databaseFile.endsWith('.sqlite')) {
    throw new Error('Backup manifest databaseFile is invalid');
  }
  if (!Number.isFinite(Date.parse(createdAt))) throw new Error('Backup manifest date is invalid');
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Backup manifest SHA-256 is invalid');
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw new Error('Backup manifest size is invalid');
  }
  if (!Number.isInteger(version) || version < 0) throw new Error('Backup userVersion is invalid');
  return {
    manifestVersion: 1,
    createdAt,
    databaseFile,
    sizeBytes,
    sha256,
    userVersion: version,
  };
}

async function readState(config: MaintenanceConfig): Promise<MaintenanceState | null> {
  try {
    const value = JSON.parse(await readFile(statePath(config), 'utf8')) as MaintenanceState;
    return value.version === 1 ? value : null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function writeState(
  config: MaintenanceConfig,
  update: (current: MaintenanceState) => MaintenanceState,
): Promise<void> {
  const directory = backupDirectory(config);
  await mkdir(directory, { recursive: true });
  const now = new Date().toISOString();
  const current =
    (await readState(config)) ?? ({ version: 1, updatedAt: now } satisfies MaintenanceState);
  const next = update(current);
  const temporary = join(directory, `${STATUS_FILE}.${randomUUID()}.partial`);
  await writeFile(
    temporary,
    `${JSON.stringify({ ...next, version: 1, updatedAt: now }, null, 2)}\n`,
    {
      encoding: 'utf8',
      flag: 'wx',
    },
  );
  await rm(statePath(config), { force: true });
  await rename(temporary, statePath(config));
}

export async function checkDatabase(
  database: RadarDatabase,
  config: MaintenanceConfig,
  now = new Date(),
): Promise<DatabaseCheckResult> {
  const result = {
    ...checkConnection(database.connection, SCHEMA_VERSION),
    checkedAt: now.toISOString(),
  };
  await writeState(config, (current) => ({ ...current, databaseCheck: result }));
  return result;
}

export async function createBackup(
  database: RadarDatabase,
  config: MaintenanceConfig,
  now = new Date(),
): Promise<BackupResult> {
  if (database.path === ':memory:') throw new Error('In-memory databases cannot be backed up');
  const directory = backupDirectory(config);
  await mkdir(directory, { recursive: true });
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const databaseFile = `news-radar-${stamp}-${randomUUID().slice(0, 8)}.sqlite`;
  const finalPath = join(directory, databaseFile);
  const partialPath = `${finalPath}.partial`;
  const manifestFile = `${databaseFile}.manifest.json`;
  const manifestPath = join(directory, manifestFile);
  const manifestPartial = `${manifestPath}.${randomUUID()}.partial`;
  try {
    await rm(partialPath, { force: true });
    await backup(database.connection, partialPath);
    const checked = verifyDatabaseFile(partialPath, userVersion(database.connection));
    if (!checked.ok) throw new Error('Backup database verification failed');
    await rename(partialPath, finalPath);
    const [fileStats, sha256] = await Promise.all([stat(finalPath), sha256File(finalPath)]);
    const manifest: BackupManifest = {
      manifestVersion: 1,
      createdAt: now.toISOString(),
      databaseFile,
      sizeBytes: fileStats.size,
      sha256,
      userVersion: checked.userVersion,
    };
    await writeFile(manifestPartial, `${JSON.stringify(manifest, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
    await rename(manifestPartial, manifestPath);
    await writeState(config, (current) => ({
      ...current,
      backup: {
        status: 'ok',
        completedAt: now.toISOString(),
        verifiedAt: checked.checkedAt,
        databaseFile,
      },
    }));
    return { ...manifest, manifestFile };
  } catch (error) {
    await Promise.all([
      rm(partialPath, { force: true }),
      rm(finalPath, { force: true }),
      rm(manifestPartial, { force: true }),
      rm(manifestPath, { force: true }),
    ]);
    await writeState(config, (current) => ({
      ...current,
      backup: {
        status: 'failed',
        completedAt: current.backup?.completedAt ?? null,
        verifiedAt: current.backup?.verifiedAt ?? null,
        databaseFile: current.backup?.databaseFile ?? null,
      },
    }));
    throw error;
  }
}

async function loadManifest(config: MaintenanceConfig, fileName: string): Promise<BackupManifest> {
  if (basename(fileName) !== fileName || !fileName.endsWith('.manifest.json')) {
    throw new Error('Manifest name must be a file in the configured backup directory');
  }
  return parseManifest(JSON.parse(await readFile(join(backupDirectory(config), fileName), 'utf8')));
}

export async function verifyBackup(
  config: MaintenanceConfig,
  requestedManifest?: string,
  now = new Date(),
): Promise<BackupResult> {
  try {
    const directory = backupDirectory(config);
    const manifests = (await readdir(directory))
      .filter((name) => name.endsWith('.sqlite.manifest.json'))
      .sort()
      .reverse();
    const manifestFile = requestedManifest ?? manifests[0];
    if (!manifestFile) throw new Error('No backup manifest is available');
    const manifest = await loadManifest(config, manifestFile);
    const filePath = join(directory, manifest.databaseFile);
    const [fileStats, sha256] = await Promise.all([stat(filePath), sha256File(filePath)]);
    if (fileStats.size !== manifest.sizeBytes)
      throw new Error('Backup size does not match manifest');
    if (sha256 !== manifest.sha256) throw new Error('Backup SHA-256 does not match manifest');
    const checked = verifyDatabaseFile(filePath, manifest.userVersion);
    if (!checked.ok) throw new Error('Backup database verification failed');
    await writeState(config, (current) => ({
      ...current,
      backup: {
        status: 'ok',
        completedAt: manifest.createdAt,
        verifiedAt: now.toISOString(),
        databaseFile: manifest.databaseFile,
      },
    }));
    return { ...manifest, manifestFile };
  } catch (error) {
    await writeState(config, (current) => ({
      ...current,
      backup: {
        status: 'failed',
        completedAt: current.backup?.completedAt ?? null,
        verifiedAt: current.backup?.verifiedAt ?? null,
        databaseFile: current.backup?.databaseFile ?? null,
      },
    }));
    throw error;
  }
}

function cutoff(now: Date, days: number): string {
  return new Date(now.getTime() - days * DAY_MS).toISOString();
}

async function oldBackupFiles(config: MaintenanceConfig, before: string): Promise<string[]> {
  const directory = backupDirectory(config);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const entries: Array<{ createdAt: string; databaseFile: string; manifestFile: string }> = [];
  for (const manifestFile of names.filter((name) => name.endsWith('.sqlite.manifest.json'))) {
    try {
      const manifest = await loadManifest(config, manifestFile);
      entries.push({
        createdAt: manifest.createdAt,
        databaseFile: manifest.databaseFile,
        manifestFile,
      });
    } catch {
      // Invalid manifests require manual review; cleanup never guesses.
    }
  }
  entries.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return entries
    .slice(1)
    .filter((entry) => entry.createdAt < before)
    .flatMap((entry) => [entry.databaseFile, entry.manifestFile]);
}

export async function planCleanup(
  database: RadarDatabase,
  config: MaintenanceConfig,
  now = new Date(),
): Promise<CleanupPlan> {
  const cutoffs = {
    successfulQueues: cutoff(now, config.successfulQueueRetentionDays),
    metrics: cutoff(now, config.metricsRetentionDays),
    deadLetters: cutoff(now, config.deadLetterRetentionDays),
    backups: cutoff(now, config.backupRetentionDays),
  };
  const successfulQueueRows = Object.fromEntries(
    QUEUE_NAMES.map((queue) => {
      const row = database.connection
        .prepare(
          `SELECT COUNT(*) AS count FROM ${queue} WHERE status = 'SUCCEEDED' AND updated_at < ?`,
        )
        .get(cutoffs.successfulQueues) as { count: number };
      return [queue, Number(row.count)];
    }),
  ) as CleanupPlan['successfulQueueRows'];
  const metricRows = Number(
    (
      database.connection
        .prepare('SELECT COUNT(*) AS count FROM run_metric WHERE recorded_at < ?')
        .get(cutoffs.metrics) as { count: number }
    ).count,
  );
  const deadLetterRows = Number(
    (
      database.connection
        .prepare('SELECT COUNT(*) AS count FROM dead_letter WHERE failed_at < ?')
        .get(cutoffs.deadLetters) as { count: number }
    ).count,
  );
  const backupFiles = await oldBackupFiles(config, cutoffs.backups);
  return {
    generatedAt: now.toISOString(),
    cutoffs,
    successfulQueueRows,
    metricRows,
    deadLetterRows,
    backupFiles,
    totalRows:
      Object.values(successfulQueueRows).reduce((total, count) => total + count, 0) +
      metricRows +
      deadLetterRows,
  };
}

export async function recordCleanupPlan(
  config: MaintenanceConfig,
  plan: CleanupPlan,
): Promise<void> {
  await writeState(config, (current) => ({
    ...current,
    cleanup: {
      status: 'planned',
      plannedAt: plan.generatedAt,
      appliedAt: current.cleanup?.appliedAt ?? null,
      deletedRows: current.cleanup?.deletedRows ?? 0,
      deletedBackups: current.cleanup?.deletedBackups ?? 0,
    },
  }));
}

export async function applyCleanup(
  database: RadarDatabase,
  config: MaintenanceConfig,
  apply: true,
  now = new Date(),
): Promise<CleanupResult> {
  if (apply !== true) throw new Error('Cleanup apply requires explicit confirmation');
  const plan = await planCleanup(database, config, now);
  try {
    database.transaction(() => {
      for (const queue of QUEUE_NAMES) {
        database.connection
          .prepare(`DELETE FROM ${queue} WHERE status = 'SUCCEEDED' AND updated_at < ?`)
          .run(plan.cutoffs.successfulQueues);
      }
      database.connection
        .prepare('DELETE FROM run_metric WHERE recorded_at < ?')
        .run(plan.cutoffs.metrics);
      database.connection
        .prepare('DELETE FROM dead_letter WHERE failed_at < ?')
        .run(plan.cutoffs.deadLetters);
    });
    for (const fileName of plan.backupFiles) {
      if (basename(fileName) !== fileName) throw new Error('Cleanup backup file is invalid');
      await rm(join(backupDirectory(config), fileName), { force: true });
    }
    const result: CleanupResult = { ...plan, applied: true, appliedAt: now.toISOString() };
    await writeState(config, (current) => ({
      ...current,
      cleanup: {
        status: 'applied',
        plannedAt: plan.generatedAt,
        appliedAt: result.appliedAt,
        deletedRows: result.totalRows,
        deletedBackups: result.backupFiles.length / 2,
      },
    }));
    return result;
  } catch (error) {
    await writeState(config, (current) => ({
      ...current,
      cleanup: {
        status: 'failed',
        plannedAt: plan.generatedAt,
        appliedAt: current.cleanup?.appliedAt ?? null,
        deletedRows: current.cleanup?.deletedRows ?? 0,
        deletedBackups: current.cleanup?.deletedBackups ?? 0,
      },
    }));
    throw error;
  }
}

export async function readMaintenanceHealth(
  config: MaintenanceConfig,
  now = new Date(),
): Promise<MaintenanceHealth> {
  const state = await readState(config);
  const lastBackupAt = state?.backup?.completedAt ?? null;
  const overdue =
    !lastBackupAt ||
    now.getTime() - new Date(lastBackupAt).getTime() > config.backupOverdueHours * 60 * 60 * 1000;
  const databaseCheck = state?.databaseCheck
    ? state.databaseCheck.ok
      ? 'ok'
      : 'failed'
    : 'unknown';
  const backupStatus = state?.backup?.status ?? 'unknown';
  const backup = backupStatus === 'failed' ? 'failed' : overdue ? 'overdue' : backupStatus;
  const degraded = databaseCheck === 'failed' || backup === 'failed' || backup === 'overdue';
  const known =
    databaseCheck !== 'unknown' || backupStatus !== 'unknown' || state?.cleanup !== undefined;
  return {
    status: degraded ? 'degraded' : known ? 'healthy' : 'unknown',
    databaseCheck,
    lastDatabaseCheckAt: state?.databaseCheck?.checkedAt ?? null,
    backup,
    lastBackupAt,
    lastBackupVerifiedAt: state?.backup?.verifiedAt ?? null,
    cleanup: state?.cleanup?.status ?? 'unknown',
    lastCleanupAt: state?.cleanup?.appliedAt ?? state?.cleanup?.plannedAt ?? null,
  };
}
