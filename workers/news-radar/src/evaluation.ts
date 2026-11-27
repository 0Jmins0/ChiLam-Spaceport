import { readFile } from 'node:fs/promises';

export const EVALUATION_DATASET_SCHEMA_VERSION = 'p7.8-evaluation-v1';
export const EVALUATION_REPORT_SCHEMA_VERSION = 'p7.8-evaluation-report-v1';
export const MAX_EVALUATION_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_EVALUATION_RECORDS = 10_000;
export const MAX_EVALUATION_ASSETS_PER_RECORD = 100;
export const MAX_EVALUATION_ID_LENGTH = 128;
export const MAX_EVALUATION_SUMMARY_LENGTH = 5_000;
export const MAX_EVALUATION_REASON_LENGTH = 64;

const TARGET_TYPES = ['NEWS_ARTICLE', 'SOCIAL_POST', 'INTERVIEW'] as const;
const OUTCOME_STATUSES = ['EVALUATED', 'FAILED', 'SKIPPED'] as const;
const SAFE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SAFE_REASON = /^[A-Z][A-Z0-9_]*$/;

type TargetType = (typeof TARGET_TYPES)[number];
type OutcomeStatus = (typeof OUTCOME_STATUSES)[number];

export interface EvaluationExpected {
  discovered?: boolean;
  relevant?: boolean;
  targetType?: TargetType;
  exclusive?: boolean;
  duplicate?: boolean;
}

export interface SummaryAssessment {
  faithful: boolean;
  concise: boolean;
  simplifiedChinese: boolean;
  noFabrication: boolean;
}

export interface EvaluationActual extends EvaluationExpected {
  summary?: string;
  summaryAssessment?: SummaryAssessment;
}

export interface EvaluationAsset {
  id: string;
  status: OutcomeStatus;
  reason?: string;
  expectedRelevant: boolean;
  actualRelevant?: boolean;
}

export interface EvaluationRecord {
  id: string;
  status: OutcomeStatus;
  reason?: string;
  expected: EvaluationExpected;
  actual?: EvaluationActual;
  assets: EvaluationAsset[];
}

export interface EvaluationDataset {
  schemaVersion: typeof EVALUATION_DATASET_SCHEMA_VERSION;
  datasetId: string;
  records: EvaluationRecord[];
}

interface AvailabilityMetric {
  available: boolean;
  evaluated: number;
}

interface AccuracyMetric extends AvailabilityMetric {
  correct: number;
  accuracy: number | null;
}

interface PassRateMetric extends AvailabilityMetric {
  pass: number;
  rate: number | null;
}

interface BinaryMetric extends AvailabilityMetric {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  trueNegatives: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

interface OutcomeSummary {
  total: number;
  evaluated: number;
  failed: number;
  skipped: number;
  failureReasons: Record<string, number>;
  skipReasons: Record<string, number>;
}

export interface EvaluationReport {
  schemaVersion: typeof EVALUATION_REPORT_SCHEMA_VERSION;
  dataset: {
    schemaVersion: typeof EVALUATION_DATASET_SCHEMA_VERSION;
    id: string;
    records: number;
    assets: number;
  };
  metrics: {
    coverage: {
      available: boolean;
      marked: number;
      expected: number;
      discovered: number;
      missed: number;
      unexpectedDiscovered: number;
      rate: number | null;
    };
    relevance: AccuracyMetric;
    targetClassification: AccuracyMetric;
    exclusive: BinaryMetric;
    summary: {
      available: boolean;
      eligible: number;
      present: number;
      missing: number;
      presenceRate: number | null;
      lengthCharacters: {
        samples: number;
        min: number | null;
        max: number | null;
        mean: number | null;
        median: number | null;
        p95: number | null;
      };
      quality: {
        available: boolean;
        evaluated: number;
        faithful: PassRateMetric;
        concise: PassRateMetric;
        simplifiedChinese: PassRateMetric;
        noFabrication: PassRateMetric;
        overall: PassRateMetric;
      };
    };
    assetRelevance: AccuracyMetric;
    duplicates: BinaryMetric & {
      hits: number;
      hitRate: number | null;
      falsePositiveRate: number | null;
    };
  };
  outcomes: {
    records: OutcomeSummary;
    assets: OutcomeSummary;
  };
}

type EvaluationInputErrorCode =
  | 'MISSING_ARGUMENT'
  | 'DATASET_READ_FAILED'
  | 'DATASET_TOO_LARGE'
  | 'INVALID_JSON'
  | 'SCHEMA_VALIDATION_FAILED';

export class EvaluationInputError extends Error {
  readonly code: EvaluationInputErrorCode;

  constructor(code: EvaluationInputErrorCode, message: string) {
    super(message);
    this.name = 'EvaluationInputError';
    this.code = code;
  }
}

function schemaError(path: string, message: string): never {
  throw new EvaluationInputError('SCHEMA_VALIDATION_FAILED', `${path} ${message}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireObject(value: unknown, path: string): Record<string, unknown> {
  if (!isObject(value)) schemaError(path, 'must be an object');
  return value;
}

function assertAllowedKeys(
  value: Record<string, unknown>,
  path: string,
  allowed: readonly string[],
): void {
  const allowedSet = new Set(allowed);
  if (Object.keys(value).some((key) => !allowedSet.has(key))) {
    schemaError(path, 'contains an unsupported field');
  }
}

function characterLength(value: string): number {
  return Array.from(value).length;
}

function requireString(value: unknown, path: string, maximum: number): string {
  if (typeof value !== 'string') schemaError(path, 'must be a string');
  if (value.length === 0) schemaError(path, 'must not be empty');
  if (characterLength(value) > maximum) schemaError(path, `exceeds ${maximum} characters`);
  return value;
}

function requireSafeIdentifier(value: unknown, path: string): string {
  const parsed = requireString(value, path, MAX_EVALUATION_ID_LENGTH);
  if (!SAFE_IDENTIFIER.test(parsed)) {
    schemaError(path, 'must use only safe identifier characters');
  }
  return parsed;
}

function requireReason(value: unknown, path: string): string {
  const parsed = requireString(value, path, MAX_EVALUATION_REASON_LENGTH);
  if (!SAFE_REASON.test(parsed)) schemaError(path, 'must be an uppercase reason code');
  return parsed;
}

function optionalBoolean(value: unknown, path: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') schemaError(path, 'must be a boolean');
  return value;
}

function optionalTargetType(value: unknown, path: string): TargetType | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !(TARGET_TYPES as readonly string[]).includes(value)) {
    schemaError(path, 'must be a supported target type');
  }
  return value as TargetType;
}

function requireStatus(value: unknown, path: string): OutcomeStatus {
  if (typeof value !== 'string' || !(OUTCOME_STATUSES as readonly string[]).includes(value)) {
    schemaError(path, 'must be EVALUATED, FAILED, or SKIPPED');
  }
  return value as OutcomeStatus;
}

function parseExpected(value: unknown, path: string): EvaluationExpected {
  const object = requireObject(value, path);
  assertAllowedKeys(object, path, [
    'discovered',
    'relevant',
    'targetType',
    'exclusive',
    'duplicate',
  ]);
  if (Object.keys(object).length === 0) schemaError(path, 'must contain at least one label');
  return {
    discovered: optionalBoolean(object.discovered, `${path}.discovered`),
    relevant: optionalBoolean(object.relevant, `${path}.relevant`),
    targetType: optionalTargetType(object.targetType, `${path}.targetType`),
    exclusive: optionalBoolean(object.exclusive, `${path}.exclusive`),
    duplicate: optionalBoolean(object.duplicate, `${path}.duplicate`),
  };
}

function parseSummaryAssessment(value: unknown, path: string): SummaryAssessment {
  const object = requireObject(value, path);
  assertAllowedKeys(object, path, ['faithful', 'concise', 'simplifiedChinese', 'noFabrication']);
  const faithful = optionalBoolean(object.faithful, `${path}.faithful`);
  const concise = optionalBoolean(object.concise, `${path}.concise`);
  const simplifiedChinese = optionalBoolean(object.simplifiedChinese, `${path}.simplifiedChinese`);
  const noFabrication = optionalBoolean(object.noFabrication, `${path}.noFabrication`);
  if (
    faithful === undefined ||
    concise === undefined ||
    simplifiedChinese === undefined ||
    noFabrication === undefined
  ) {
    schemaError(path, 'must contain all four quality labels');
  }
  return { faithful, concise, simplifiedChinese, noFabrication };
}

function parseActual(value: unknown, path: string): EvaluationActual {
  const object = requireObject(value, path);
  assertAllowedKeys(object, path, [
    'discovered',
    'relevant',
    'targetType',
    'exclusive',
    'summary',
    'summaryAssessment',
    'duplicate',
  ]);
  if (Object.keys(object).length === 0) schemaError(path, 'must contain at least one result');
  const summary = object.summary;
  if (summary !== undefined) {
    if (typeof summary !== 'string') schemaError(`${path}.summary`, 'must be a string');
    if (characterLength(summary) > MAX_EVALUATION_SUMMARY_LENGTH) {
      schemaError(`${path}.summary`, `exceeds ${MAX_EVALUATION_SUMMARY_LENGTH} characters`);
    }
  }
  const summaryAssessment =
    object.summaryAssessment === undefined
      ? undefined
      : parseSummaryAssessment(object.summaryAssessment, `${path}.summaryAssessment`);
  if (summaryAssessment && (typeof summary !== 'string' || summary.trim().length === 0)) {
    schemaError(`${path}.summary`, 'must be non-empty when summaryAssessment is provided');
  }
  return {
    discovered: optionalBoolean(object.discovered, `${path}.discovered`),
    relevant: optionalBoolean(object.relevant, `${path}.relevant`),
    targetType: optionalTargetType(object.targetType, `${path}.targetType`),
    exclusive: optionalBoolean(object.exclusive, `${path}.exclusive`),
    summary,
    summaryAssessment,
    duplicate: optionalBoolean(object.duplicate, `${path}.duplicate`),
  };
}

function validateOutcome(
  status: OutcomeStatus,
  reasonValue: unknown,
  path: string,
): string | undefined {
  if (status === 'EVALUATED') {
    if (reasonValue !== undefined) schemaError(`${path}.reason`, 'is not allowed when evaluated');
    return undefined;
  }
  if (reasonValue === undefined) schemaError(`${path}.reason`, 'is required');
  return requireReason(reasonValue, `${path}.reason`);
}

function parseAsset(value: unknown, path: string): EvaluationAsset {
  const object = requireObject(value, path);
  assertAllowedKeys(object, path, ['id', 'status', 'reason', 'expectedRelevant', 'actualRelevant']);
  const status = requireStatus(object.status, `${path}.status`);
  const expectedRelevant = optionalBoolean(object.expectedRelevant, `${path}.expectedRelevant`);
  if (expectedRelevant === undefined) schemaError(`${path}.expectedRelevant`, 'is required');
  const actualRelevant = optionalBoolean(object.actualRelevant, `${path}.actualRelevant`);
  if (status === 'EVALUATED' && actualRelevant === undefined) {
    schemaError(`${path}.actualRelevant`, 'is required when evaluated');
  }
  return {
    id: requireSafeIdentifier(object.id, `${path}.id`),
    status,
    reason: validateOutcome(status, object.reason, path),
    expectedRelevant,
    actualRelevant,
  };
}

function parseRecord(value: unknown, path: string): EvaluationRecord {
  const object = requireObject(value, path);
  assertAllowedKeys(object, path, ['id', 'status', 'reason', 'expected', 'actual', 'assets']);
  const status = requireStatus(object.status, `${path}.status`);
  const actual =
    object.actual === undefined ? undefined : parseActual(object.actual, `${path}.actual`);
  if (status === 'EVALUATED' && actual === undefined) {
    schemaError(`${path}.actual`, 'is required when evaluated');
  }
  const rawAssets = object.assets ?? [];
  if (!Array.isArray(rawAssets)) schemaError(`${path}.assets`, 'must be an array');
  if (rawAssets.length > MAX_EVALUATION_ASSETS_PER_RECORD) {
    schemaError(`${path}.assets`, `cannot exceed ${MAX_EVALUATION_ASSETS_PER_RECORD} items`);
  }
  const assets = rawAssets.map((asset, index) => parseAsset(asset, `${path}.assets[${index}]`));
  const assetIds = new Set<string>();
  for (let index = 0; index < assets.length; index += 1) {
    if (assetIds.has(assets[index].id)) {
      schemaError(`${path}.assets[${index}].id`, 'must be unique within the record');
    }
    assetIds.add(assets[index].id);
  }
  return {
    id: requireSafeIdentifier(object.id, `${path}.id`),
    status,
    reason: validateOutcome(status, object.reason, path),
    expected: parseExpected(object.expected, `${path}.expected`),
    actual,
    assets,
  };
}

export function parseEvaluationDataset(value: unknown): EvaluationDataset {
  const root = requireObject(value, '$');
  assertAllowedKeys(root, '$', ['schemaVersion', 'datasetId', 'records']);
  if (root.schemaVersion !== EVALUATION_DATASET_SCHEMA_VERSION) {
    schemaError('$.schemaVersion', 'is not supported');
  }
  const rawRecords = root.records;
  if (!Array.isArray(rawRecords)) schemaError('$.records', 'must be an array');
  if (rawRecords.length === 0) schemaError('$.records', 'must not be empty');
  if (rawRecords.length > MAX_EVALUATION_RECORDS) {
    schemaError('$.records', `cannot exceed ${MAX_EVALUATION_RECORDS} items`);
  }
  const records = rawRecords.map((record, index) => parseRecord(record, `$.records[${index}]`));
  const recordIds = new Set<string>();
  for (let index = 0; index < records.length; index += 1) {
    if (recordIds.has(records[index].id)) {
      schemaError(`$.records[${index}].id`, 'must be unique');
    }
    recordIds.add(records[index].id);
  }
  return {
    schemaVersion: EVALUATION_DATASET_SCHEMA_VERSION,
    datasetId: requireSafeIdentifier(root.datasetId, '$.datasetId'),
    records,
  };
}

function roundMetric(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function divide(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : roundMetric(numerator / denominator);
}

function accuracyMetric(evaluated: number, correct: number): AccuracyMetric {
  return {
    available: evaluated > 0,
    evaluated,
    correct,
    accuracy: divide(correct, evaluated),
  };
}

function passRateMetric(evaluated: number, pass: number): PassRateMetric {
  return {
    available: evaluated > 0,
    evaluated,
    pass,
    rate: divide(pass, evaluated),
  };
}

function binaryMetric(
  evaluated: number,
  truePositives: number,
  falsePositives: number,
  falseNegatives: number,
  trueNegatives: number,
): BinaryMetric {
  const precision = divide(truePositives, truePositives + falsePositives);
  const recall = divide(truePositives, truePositives + falseNegatives);
  const f1 =
    precision === null || recall === null
      ? null
      : precision + recall === 0
        ? 0
        : roundMetric((2 * precision * recall) / (precision + recall));
  return {
    available: evaluated > 0,
    evaluated,
    truePositives,
    falsePositives,
    falseNegatives,
    trueNegatives,
    precision,
    recall,
    f1,
  };
}

function summarizeBinaryPairs(pairs: Array<[boolean, boolean]>): BinaryMetric {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let trueNegatives = 0;
  for (const [expected, actual] of pairs) {
    if (expected && actual) truePositives += 1;
    else if (!expected && actual) falsePositives += 1;
    else if (expected && !actual) falseNegatives += 1;
    else trueNegatives += 1;
  }
  return binaryMetric(pairs.length, truePositives, falsePositives, falseNegatives, trueNegatives);
}

function percentileNearestRank(sorted: number[], percentile: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.max(0, Math.ceil(sorted.length * percentile) - 1);
  return sorted[index];
}

function summarizeLengths(
  lengths: number[],
): EvaluationReport['metrics']['summary']['lengthCharacters'] {
  const sorted = [...lengths].sort((left, right) => left - right);
  if (sorted.length === 0) {
    return { samples: 0, min: null, max: null, mean: null, median: null, p95: null };
  }
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  return {
    samples: sorted.length,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    mean: roundMetric(sorted.reduce((sum, length) => sum + length, 0) / sorted.length),
    median: roundMetric(median),
    p95: percentileNearestRank(sorted, 0.95),
  };
}

function incrementReason(reasons: Map<string, number>, reason: string | undefined): void {
  if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
}

function sortedReasonObject(reasons: Map<string, number>): Record<string, number> {
  return Object.fromEntries(
    [...reasons.entries()].sort(([left], [right]) => left.localeCompare(right)),
  );
}

function summarizeOutcomes(
  values: Array<{ status: OutcomeStatus; reason?: string }>,
): OutcomeSummary {
  let evaluated = 0;
  let failed = 0;
  let skipped = 0;
  const failureReasons = new Map<string, number>();
  const skipReasons = new Map<string, number>();
  for (const value of values) {
    if (value.status === 'EVALUATED') evaluated += 1;
    if (value.status === 'FAILED') {
      failed += 1;
      incrementReason(failureReasons, value.reason);
    }
    if (value.status === 'SKIPPED') {
      skipped += 1;
      incrementReason(skipReasons, value.reason);
    }
  }
  return {
    total: values.length,
    evaluated,
    failed,
    skipped,
    failureReasons: sortedReasonObject(failureReasons),
    skipReasons: sortedReasonObject(skipReasons),
  };
}

export function evaluateDataset(dataset: EvaluationDataset): EvaluationReport {
  let coverageMarked = 0;
  let coverageExpected = 0;
  let coverageDiscovered = 0;
  let coverageUnexpected = 0;
  let relevanceEvaluated = 0;
  let relevanceCorrect = 0;
  let targetEvaluated = 0;
  let targetCorrect = 0;
  let assetEvaluated = 0;
  let assetCorrect = 0;
  const exclusivePairs: Array<[boolean, boolean]> = [];
  const duplicatePairs: Array<[boolean, boolean]> = [];
  const summaryLengths: number[] = [];
  let summaryEligible = 0;
  let summaryPresent = 0;
  let summaryQualityEvaluated = 0;
  let summaryFaithfulPass = 0;
  let summaryConcisePass = 0;
  let summarySimplifiedChinesePass = 0;
  let summaryNoFabricationPass = 0;
  let summaryOverallPass = 0;
  const assets = dataset.records.flatMap((record) => record.assets);

  for (const record of dataset.records) {
    if (record.expected.discovered !== undefined && record.actual?.discovered !== undefined) {
      coverageMarked += 1;
      if (record.expected.discovered) {
        coverageExpected += 1;
        if (record.actual.discovered) coverageDiscovered += 1;
      } else if (record.actual.discovered) {
        coverageUnexpected += 1;
      }
    }

    if (record.status !== 'EVALUATED' || !record.actual) continue;
    if (record.expected.relevant !== undefined && record.actual.relevant !== undefined) {
      relevanceEvaluated += 1;
      if (record.expected.relevant === record.actual.relevant) relevanceCorrect += 1;
    }
    if (record.expected.targetType !== undefined && record.actual.targetType !== undefined) {
      targetEvaluated += 1;
      if (record.expected.targetType === record.actual.targetType) targetCorrect += 1;
    }
    if (record.expected.exclusive !== undefined && record.actual.exclusive !== undefined) {
      exclusivePairs.push([record.expected.exclusive, record.actual.exclusive]);
    }
    if (record.expected.duplicate !== undefined && record.actual.duplicate !== undefined) {
      duplicatePairs.push([record.expected.duplicate, record.actual.duplicate]);
    }
    if (record.expected.relevant === true) {
      summaryEligible += 1;
      const summary = record.actual.summary?.trim() ?? '';
      if (summary.length > 0) {
        summaryPresent += 1;
        summaryLengths.push(characterLength(summary));
      }
    }
    if (record.actual.summaryAssessment) {
      const assessment = record.actual.summaryAssessment;
      summaryQualityEvaluated += 1;
      if (assessment.faithful) summaryFaithfulPass += 1;
      if (assessment.concise) summaryConcisePass += 1;
      if (assessment.simplifiedChinese) summarySimplifiedChinesePass += 1;
      if (assessment.noFabrication) summaryNoFabricationPass += 1;
      if (
        assessment.faithful &&
        assessment.concise &&
        assessment.simplifiedChinese &&
        assessment.noFabrication
      ) {
        summaryOverallPass += 1;
      }
    }
  }

  for (const asset of assets) {
    if (asset.status !== 'EVALUATED' || asset.actualRelevant === undefined) continue;
    assetEvaluated += 1;
    if (asset.expectedRelevant === asset.actualRelevant) assetCorrect += 1;
  }

  const exclusive = summarizeBinaryPairs(exclusivePairs);
  const duplicates = summarizeBinaryPairs(duplicatePairs);
  return {
    schemaVersion: EVALUATION_REPORT_SCHEMA_VERSION,
    dataset: {
      schemaVersion: dataset.schemaVersion,
      id: dataset.datasetId,
      records: dataset.records.length,
      assets: assets.length,
    },
    metrics: {
      coverage: {
        available: coverageMarked > 0,
        marked: coverageMarked,
        expected: coverageExpected,
        discovered: coverageDiscovered,
        missed: coverageExpected - coverageDiscovered,
        unexpectedDiscovered: coverageUnexpected,
        rate: divide(coverageDiscovered, coverageExpected),
      },
      relevance: accuracyMetric(relevanceEvaluated, relevanceCorrect),
      targetClassification: accuracyMetric(targetEvaluated, targetCorrect),
      exclusive,
      summary: {
        available: summaryEligible > 0,
        eligible: summaryEligible,
        present: summaryPresent,
        missing: summaryEligible - summaryPresent,
        presenceRate: divide(summaryPresent, summaryEligible),
        lengthCharacters: summarizeLengths(summaryLengths),
        quality: {
          available: summaryQualityEvaluated > 0,
          evaluated: summaryQualityEvaluated,
          faithful: passRateMetric(summaryQualityEvaluated, summaryFaithfulPass),
          concise: passRateMetric(summaryQualityEvaluated, summaryConcisePass),
          simplifiedChinese: passRateMetric(summaryQualityEvaluated, summarySimplifiedChinesePass),
          noFabrication: passRateMetric(summaryQualityEvaluated, summaryNoFabricationPass),
          overall: passRateMetric(summaryQualityEvaluated, summaryOverallPass),
        },
      },
      assetRelevance: accuracyMetric(assetEvaluated, assetCorrect),
      duplicates: {
        ...duplicates,
        hits: duplicates.truePositives,
        hitRate: duplicates.recall,
        falsePositiveRate: divide(
          duplicates.falsePositives,
          duplicates.falsePositives + duplicates.trueNegatives,
        ),
      },
    },
    outcomes: {
      records: summarizeOutcomes(dataset.records),
      assets: summarizeOutcomes(assets),
    },
  };
}

export async function evaluateFile(path: string): Promise<EvaluationReport> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch {
    throw new EvaluationInputError('DATASET_READ_FAILED', 'Unable to read evaluation dataset.');
  }
  if (bytes.byteLength > MAX_EVALUATION_FILE_BYTES) {
    throw new EvaluationInputError(
      'DATASET_TOO_LARGE',
      `Evaluation dataset exceeds ${MAX_EVALUATION_FILE_BYTES} bytes.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new EvaluationInputError('INVALID_JSON', 'Evaluation dataset is not valid JSON.');
  }
  return evaluateDataset(parseEvaluationDataset(parsed));
}

export function evaluationErrorPayload(error: unknown): {
  schemaVersion: typeof EVALUATION_REPORT_SCHEMA_VERSION;
  error: { code: string; message: string };
} {
  if (error instanceof EvaluationInputError) {
    return {
      schemaVersion: EVALUATION_REPORT_SCHEMA_VERSION,
      error: { code: error.code, message: error.message },
    };
  }
  return {
    schemaVersion: EVALUATION_REPORT_SCHEMA_VERSION,
    error: { code: 'EVALUATION_FAILED', message: 'Evaluation failed.' },
  };
}
