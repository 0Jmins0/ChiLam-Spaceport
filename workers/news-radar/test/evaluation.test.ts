import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  EVALUATION_DATASET_SCHEMA_VERSION,
  MAX_EVALUATION_FILE_BYTES,
  MAX_EVALUATION_RECORDS,
  MAX_EVALUATION_SUMMARY_LENGTH,
  EvaluationInputError,
  evaluateDataset,
  evaluateFile,
  parseEvaluationDataset,
} from '#src/evaluation';

const fixturePath = fileURLToPath(new URL('./fixtures/evaluation-synthetic.json', import.meta.url));
const workerDirectory = dirname(dirname(fileURLToPath(import.meta.url)));

function fixtureValue(): unknown {
  return JSON.parse(readFileSync(fixturePath, 'utf8'));
}

function minimalRecord(id: string): Record<string, unknown> {
  return {
    id,
    status: 'EVALUATED',
    expected: { relevant: true },
    actual: { relevant: true, summary: '摘要' },
    assets: [],
  };
}

test('computes deterministic aggregate metrics from the synthetic fixture', async () => {
  const report = await evaluateFile(fixturePath);
  assert.deepEqual(report.dataset, {
    schemaVersion: EVALUATION_DATASET_SCHEMA_VERSION,
    id: 'synthetic-week-v1',
    records: 6,
    assets: 6,
  });
  assert.deepEqual(report.metrics.coverage, {
    available: true,
    marked: 6,
    expected: 5,
    discovered: 3,
    missed: 2,
    unexpectedDiscovered: 1,
    rate: 0.6,
  });
  assert.deepEqual(report.metrics.relevance, {
    available: true,
    evaluated: 4,
    correct: 3,
    accuracy: 0.75,
  });
  assert.deepEqual(report.metrics.targetClassification, {
    available: true,
    evaluated: 3,
    correct: 2,
    accuracy: 0.666667,
  });
  assert.deepEqual(report.metrics.exclusive, {
    available: true,
    evaluated: 4,
    truePositives: 1,
    falsePositives: 1,
    falseNegatives: 1,
    trueNegatives: 1,
    precision: 0.5,
    recall: 0.5,
    f1: 0.5,
  });
  assert.deepEqual(report.metrics.summary, {
    available: true,
    eligible: 3,
    present: 2,
    missing: 1,
    presenceRate: 0.666667,
    lengthCharacters: {
      samples: 2,
      min: 10,
      max: 11,
      mean: 10.5,
      median: 10.5,
      p95: 11,
    },
    quality: {
      available: true,
      evaluated: 2,
      faithful: { available: true, evaluated: 2, pass: 2, rate: 1 },
      concise: { available: true, evaluated: 2, pass: 1, rate: 0.5 },
      simplifiedChinese: { available: true, evaluated: 2, pass: 2, rate: 1 },
      noFabrication: { available: true, evaluated: 2, pass: 1, rate: 0.5 },
      overall: { available: true, evaluated: 2, pass: 1, rate: 0.5 },
    },
  });
  assert.deepEqual(report.metrics.assetRelevance, {
    available: true,
    evaluated: 4,
    correct: 3,
    accuracy: 0.75,
  });
  assert.deepEqual(report.metrics.duplicates, {
    available: true,
    evaluated: 4,
    truePositives: 1,
    falsePositives: 1,
    falseNegatives: 1,
    trueNegatives: 1,
    precision: 0.5,
    recall: 0.5,
    f1: 0.5,
    hits: 1,
    hitRate: 0.5,
    falsePositiveRate: 0.5,
  });
  assert.deepEqual(report.outcomes.records, {
    total: 6,
    evaluated: 4,
    failed: 1,
    skipped: 1,
    failureReasons: { PARSE_ERROR: 1 },
    skipReasons: { ACCESS_RESTRICTED: 1 },
  });
  assert.deepEqual(report.outcomes.assets, {
    total: 6,
    evaluated: 4,
    failed: 1,
    skipped: 1,
    failureReasons: { ASSET_UNREADABLE: 1 },
    skipReasons: { UNSUPPORTED_MEDIA: 1 },
  });

  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, /张智霖|官方账号/);
  assert.equal(serialized.includes(fixturePath), false);
});

test('reports unavailable optional metrics instead of inventing denominators', () => {
  const dataset = parseEvaluationDataset({
    schemaVersion: EVALUATION_DATASET_SCHEMA_VERSION,
    datasetId: 'minimal-v1',
    records: [
      {
        id: 'record-001',
        status: 'EVALUATED',
        expected: { relevant: false },
        actual: { relevant: false },
      },
      {
        id: 'record-002',
        status: 'FAILED',
        reason: 'MODEL_FAILED',
        expected: { relevant: true },
        actual: {
          summary: 'failed output must not enter the denominator',
          summaryAssessment: {
            faithful: true,
            concise: true,
            simplifiedChinese: true,
            noFabrication: true,
          },
        },
      },
    ],
  });
  const report = evaluateDataset(dataset);
  assert.equal(report.metrics.coverage.available, false);
  assert.equal(report.metrics.coverage.rate, null);
  assert.equal(report.metrics.exclusive.available, false);
  assert.equal(report.metrics.exclusive.precision, null);
  assert.equal(report.metrics.summary.available, false);
  assert.equal(report.metrics.summary.lengthCharacters.mean, null);
  assert.equal(report.metrics.summary.quality.available, false);
  assert.equal(report.metrics.summary.quality.evaluated, 0);
  assert.equal(report.metrics.summary.quality.overall.rate, null);
});

test('validates the strict schema, record limit, field lengths, reason codes, and IDs', () => {
  const withBody = fixtureValue() as { records: Array<Record<string, unknown>> };
  withBody.records[0].body = 'must not be accepted';
  assert.throws(
    () => parseEvaluationDataset(withBody),
    (error) => error instanceof EvaluationInputError && error.code === 'SCHEMA_VALIDATION_FAILED',
  );

  const tooManyRecords = {
    schemaVersion: EVALUATION_DATASET_SCHEMA_VERSION,
    datasetId: 'too-many-v1',
    records: Array.from({ length: MAX_EVALUATION_RECORDS + 1 }, (_, index) =>
      minimalRecord(`record-${index}`),
    ),
  };
  assert.throws(() => parseEvaluationDataset(tooManyRecords), /cannot exceed/);

  const longSummary = {
    schemaVersion: EVALUATION_DATASET_SCHEMA_VERSION,
    datasetId: 'long-summary-v1',
    records: [
      {
        ...minimalRecord('record-001'),
        actual: { relevant: true, summary: '字'.repeat(MAX_EVALUATION_SUMMARY_LENGTH + 1) },
      },
    ],
  };
  assert.throws(() => parseEvaluationDataset(longSummary), /exceeds/);

  const incompleteAssessment = {
    schemaVersion: EVALUATION_DATASET_SCHEMA_VERSION,
    datasetId: 'incomplete-assessment-v1',
    records: [
      {
        ...minimalRecord('record-001'),
        actual: {
          relevant: true,
          summary: 'summary',
          summaryAssessment: {
            faithful: true,
            concise: true,
            simplifiedChinese: true,
          },
        },
      },
    ],
  };
  assert.throws(() => parseEvaluationDataset(incompleteAssessment), /all four quality labels/);

  const assessmentWithoutSummary = {
    schemaVersion: EVALUATION_DATASET_SCHEMA_VERSION,
    datasetId: 'assessment-without-summary-v1',
    records: [
      {
        ...minimalRecord('record-001'),
        actual: {
          relevant: true,
          summaryAssessment: {
            faithful: true,
            concise: true,
            simplifiedChinese: true,
            noFabrication: true,
          },
        },
      },
    ],
  };
  assert.throws(() => parseEvaluationDataset(assessmentWithoutSummary), /must be non-empty/);

  const unsafeReason = {
    schemaVersion: EVALUATION_DATASET_SCHEMA_VERSION,
    datasetId: 'unsafe-reason-v1',
    records: [
      {
        id: 'record-001',
        status: 'FAILED',
        reason: 'C:\\private\\dataset.json',
        expected: { discovered: true },
      },
    ],
  };
  assert.throws(() => parseEvaluationDataset(unsafeReason), /uppercase reason code/);

  const duplicateIds = {
    schemaVersion: EVALUATION_DATASET_SCHEMA_VERSION,
    datasetId: 'duplicate-id-v1',
    records: [minimalRecord('record-001'), minimalRecord('record-001')],
  };
  assert.throws(() => parseEvaluationDataset(duplicateIds), /must be unique/);

  assert.throws(
    () =>
      parseEvaluationDataset({
        schemaVersion: EVALUATION_DATASET_SCHEMA_VERSION,
        datasetId: 'C:private-dataset',
        records: [minimalRecord('record-001')],
      }),
    /safe identifier characters/,
  );
});

test('rejects invalid JSON and oversized files without exposing their paths', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-evaluation-'));
  const invalidPath = join(directory, 'private-invalid.json');
  const oversizedPath = join(directory, 'private-oversized.json');
  try {
    writeFileSync(invalidPath, '{invalid', 'utf8');
    await assert.rejects(
      () => evaluateFile(invalidPath),
      (error) =>
        error instanceof EvaluationInputError &&
        error.code === 'INVALID_JSON' &&
        !error.message.includes(invalidPath),
    );
    writeFileSync(oversizedPath, Buffer.alloc(MAX_EVALUATION_FILE_BYTES + 1, 0x20));
    await assert.rejects(
      () => evaluateFile(oversizedPath),
      (error) =>
        error instanceof EvaluationInputError &&
        error.code === 'DATASET_TOO_LARGE' &&
        !error.message.includes(oversizedPath),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('runs the evaluate CLI without config, SQLite, Ollama, Agent credentials, or path output', () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-evaluation-cli-'));
  try {
    const result = spawnSync(process.execPath, ['src/index.ts', 'evaluate', fixturePath], {
      cwd: workerDirectory,
      encoding: 'utf8',
      env: {
        ...process.env,
        NEWS_RADAR_CONFIG: join(directory, 'missing-config.json'),
        NEWS_RADAR_AGENT_SECRET: '',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout) as { dataset: { id: string } };
    assert.equal(report.dataset.id, 'synthetic-week-v1');
    assert.equal(result.stdout.includes(fixturePath), false);
    assert.doesNotMatch(result.stdout, /127\.0\.0\.1:11434|NEWS_RADAR_AGENT_SECRET/);

    const missingPath = join(directory, 'private', 'missing.json');
    const failed = spawnSync(process.execPath, ['src/index.ts', 'evaluate', missingPath], {
      cwd: workerDirectory,
      encoding: 'utf8',
      env: { ...process.env, NEWS_RADAR_CONFIG: join(directory, 'also-missing.json') },
    });
    assert.equal(failed.status, 1);
    const error = JSON.parse(failed.stderr) as { error: { code: string } };
    assert.equal(error.error.code, 'DATASET_READ_FAILED');
    assert.equal(failed.stderr.includes(missingPath), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
