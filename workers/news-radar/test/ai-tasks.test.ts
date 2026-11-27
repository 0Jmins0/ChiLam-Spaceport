import assert from 'node:assert/strict';
import test from 'node:test';

import {
  IMAGE_ANALYSIS_SCHEMA,
  NEWS_ANALYSIS_SCHEMA,
  buildImageAnalysisMessages,
  buildNewsAnalysisMessages,
} from '#src/ai-tasks';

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
});

test('builds image tasks without making an authorization claim', () => {
  const messages = buildImageAnalysisMessages({
    pageUrl: 'https://example.test/news',
    imageBase64: 'aW1hZ2U=',
  });
  assert.deepEqual(messages[1].images, ['aW1hZ2U=']);
  assert.equal(IMAGE_ANALYSIS_SCHEMA.properties?.authorization, undefined);
});
