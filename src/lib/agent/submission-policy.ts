import type { IngestionSubmissionV1, ValidationIssue } from './contracts';
import { validateExternalHttpUrl } from './ssrf';

export function validateSubmissionStoredUrls(submission: IngestionSubmissionV1): ValidationIssue[] {
  const urls = [
    ...submission.drafts.flatMap((draft) =>
      [draft.originalUrl, draft.canonicalUrl].filter(Boolean),
    ),
    ...submission.assets.flatMap((asset) =>
      [asset.sourceUrl, asset.originalPageUrl].filter(Boolean),
    ),
  ] as string[];
  return urls.flatMap((url) => {
    const result = validateExternalHttpUrl(url);
    return result.ok ? [] : [{ path: url, code: result.code, message: result.reason }];
  });
}
