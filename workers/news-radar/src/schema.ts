export const SCHEMA_VERSION = 1;

const queueTable = (name: string) => `
CREATE TABLE IF NOT EXISTS ${name} (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  source_key TEXT,
  dedupe_key TEXT,
  payload_json TEXT NOT NULL,
  result_json TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'RUNNING', 'RETRY', 'SUCCEEDED', 'DEAD')),
  priority INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  available_at TEXT NOT NULL,
  locked_by TEXT,
  locked_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ${name}_dedupe_key_idx
  ON ${name}(dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ${name}_claim_idx
  ON ${name}(status, available_at, priority DESC, created_at);
CREATE INDEX IF NOT EXISTS ${name}_lease_idx
  ON ${name}(status, locked_at);
`;

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS source_state (
  source_key TEXT PRIMARY KEY,
  source_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  checkpoint TEXT,
  etag TEXT,
  last_modified TEXT,
  last_success_at TEXT,
  last_failure_at TEXT,
  failure_count INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

${queueTable('fetch_job')}
${queueTable('ai_job')}
${queueTable('asset_job')}
${queueTable('outbox')}

CREATE TABLE IF NOT EXISTS dedupe_record (
  kind TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  source_key TEXT,
  canonical_value TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (kind, fingerprint)
);
CREATE INDEX IF NOT EXISTS dedupe_record_source_idx
  ON dedupe_record(source_key, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS checkpoint (
  namespace TEXT NOT NULL,
  checkpoint_key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (namespace, checkpoint_key)
);

CREATE TABLE IF NOT EXISTS run_metric (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT,
  name TEXT NOT NULL,
  value REAL NOT NULL,
  unit TEXT,
  labels_json TEXT NOT NULL DEFAULT '{}',
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS run_metric_name_time_idx
  ON run_metric(name, recorded_at DESC);

CREATE TABLE IF NOT EXISTS dead_letter (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  queue_name TEXT NOT NULL,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  error TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  failed_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS dead_letter_queue_time_idx
  ON dead_letter(queue_name, failed_at DESC);

PRAGMA user_version = ${SCHEMA_VERSION};
`;
