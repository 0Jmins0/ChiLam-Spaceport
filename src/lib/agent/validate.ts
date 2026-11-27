import Ajv2020, { type ErrorObject } from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import schema from '../../../contracts/ingestion-v1.schema.json';
import type { IngestionSubmissionV1, ValidationIssue, ValidationResult } from './contracts';

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateSubmission = ajv.compile<IngestionSubmissionV1>(schema);

function toIssue(error: ErrorObject): ValidationIssue {
  return {
    path: error.instancePath || '/',
    code: error.keyword,
    message: error.message || '字段不符合协议',
  };
}

function validateCrossReferences(data: IngestionSubmissionV1): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const draftIds = new Set<string>();
  const assetIds = new Set<string>();

  data.drafts.forEach((draft, index) => {
    if (draftIds.has(draft.clientDraftId)) {
      issues.push({
        path: `/drafts/${index}/clientDraftId`,
        code: 'duplicate',
        message: 'clientDraftId 不能重复',
      });
    }
    draftIds.add(draft.clientDraftId);
  });

  data.assets.forEach((asset, index) => {
    if (assetIds.has(asset.clientAssetId)) {
      issues.push({
        path: `/assets/${index}/clientAssetId`,
        code: 'duplicate',
        message: 'clientAssetId 不能重复',
      });
    }
    assetIds.add(asset.clientAssetId);
    if (!draftIds.has(asset.clientDraftId)) {
      issues.push({
        path: `/assets/${index}/clientDraftId`,
        code: 'reference',
        message: '素材必须引用同一请求中的草稿',
      });
    }
    const cacheSegments = asset.localCacheKey?.split('/') ?? [];
    if (
      asset.localCacheKey &&
      (asset.localCacheKey.startsWith('/') ||
        asset.localCacheKey.includes('\\') ||
        asset.localCacheKey.includes(':') ||
        !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(asset.localCacheKey) ||
        cacheSegments.some((segment) => !segment || segment === '.' || segment === '..'))
    ) {
      issues.push({
        path: `/assets/${index}/localCacheKey`,
        code: 'format',
        message: 'localCacheKey must be an opaque relative cache key',
      });
    }
  });

  data.drafts.forEach((draft, draftIndex) => {
    draft.assetIds?.forEach((assetId, assetIndex) => {
      if (!assetIds.has(assetId)) {
        issues.push({
          path: `/drafts/${draftIndex}/assetIds/${assetIndex}`,
          code: 'reference',
          message: '草稿引用了不存在的素材',
        });
      }
    });
  });

  return issues;
}

export function validateIngestionSubmission(
  value: unknown,
): ValidationResult<IngestionSubmissionV1> {
  if (!validateSubmission(value)) {
    return { success: false, issues: (validateSubmission.errors || []).map(toIssue) };
  }

  const issues = validateCrossReferences(value);
  return issues.length > 0 ? { success: false, issues } : { success: true, data: value };
}
