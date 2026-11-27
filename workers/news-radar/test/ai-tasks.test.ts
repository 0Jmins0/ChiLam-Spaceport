import assert from 'node:assert/strict';
import test from 'node:test';

import {
  IMAGE_ANALYSIS_SCHEMA,
  NEWS_ANALYSIS_SCHEMA,
  buildImageAnalysisMessages,
  buildNewsAnalysisMessages,
} from '#src/ai-tasks';
import { validateJsonSchema } from '#src/json-schema';

test('builds news tasks with an explicit untrusted-data boundary', () => {
  const messages = buildNewsAnalysisMessages({
    sourceName: 'Source',
    sourceUrl: 'https://example.test/news',
    originalTitle: 'Title',
    rawText: 'Article body',
  });
  assert.match(messages[0].content, /untrusted data/);
  assert.match(messages[0].content, /Never invent/);
  assert.ok(NEWS_ANALYSIS_SCHEMA.required?.includes('uncertainties'));
  assert.ok(NEWS_ANALYSIS_SCHEMA.required?.includes('suggestedTitle'));
  assert.ok(NEWS_ANALYSIS_SCHEMA.required?.includes('category'));
  assert.equal(NEWS_ANALYSIS_SCHEMA.properties?.tags?.maxItems, 20);
  assert.equal(NEWS_ANALYSIS_SCHEMA.properties?.uncertainties?.maxItems, 20);
});

test('rejects excessive or duplicate structured AI array output', () => {
  const base = {
    relevant: true,
    suggestedTitle: 'Title',
    simplifiedChineseSummary: 'Summary',
    category: 'NEWS',
    targetType: 'NEWS_ARTICLE',
    priority: 'B',
    exclusiveCandidate: false,
    uncertainties: [],
  };
  assert.match(
    validateJsonSchema(NEWS_ANALYSIS_SCHEMA, { ...base, tags: Array(21).fill('tag') }).join(' '),
    /too many items/,
  );
  assert.match(
    validateJsonSchema(NEWS_ANALYSIS_SCHEMA, { ...base, tags: ['tag', 'tag'] }).join(' '),
    /duplicate items/,
  );
});

test('builds image tasks without making an authorization claim', () => {
  const messages = buildImageAnalysisMessages({
    pageUrl: 'https://example.test/news',
    imageBase64: 'aW1hZ2U=',
  });
  assert.deepEqual(messages[1].images, ['aW1hZ2U=']);
  assert.equal(IMAGE_ANALYSIS_SCHEMA.properties?.authorization, undefined);
});
