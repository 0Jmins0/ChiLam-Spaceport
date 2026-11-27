import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createAgentSignature,
  redactAgentLogValue,
  validateExternalHttpUrl,
  validateIngestionSubmission,
  validateResolvedExternalAddresses,
  verifyAgentSignature,
  type AgentSignatureInput,
} from '../../src/lib/agent';

const validSubmission = {
  schemaVersion: '1.0',
  submittedAt: '2026-11-27T12:00:00.000Z',
  run: {
    clientRunId: 'run-1',
    sourceKey: 'official-youtube',
    sourceName: 'Official YouTube',
    collectorVersion: '0.1.0',
    mode: 'API',
    startedAt: '2026-11-27T11:59:00.000Z',
    finishedAt: '2026-11-27T12:00:00.000Z',
    outcome: 'SUCCESS',
    discoveredCount: 1,
    duplicateCount: 0,
    failedCount: 0,
  },
  drafts: [
    {
      clientDraftId: 'draft-1',
      sourceName: 'Official YouTube',
      sourcePlatform: 'YOUTUBE',
      originalTitle: '采访标题',
      originalUrl: 'https://www.youtube.com/watch?v=abc123',
      collectedAt: '2026-11-27T12:00:00.000Z',
      targetType: 'INTERVIEW',
      priority: 'A',
      assetIds: ['asset-1'],
    },
  ],
  assets: [
    {
      clientAssetId: 'asset-1',
      clientDraftId: 'draft-1',
      type: 'EMBED',
      sourceUrl: 'https://www.youtube.com/watch?v=abc123',
      discoveredAt: '2026-11-27T12:00:00.000Z',
      rightsStatus: 'EMBED_ONLY',
    },
  ],
};

test('ingestion v1 JSON Schema 接受有效请求并校验素材引用', () => {
  const valid = validateIngestionSubmission(validSubmission);
  assert.equal(valid.success, true);

  const invalid = validateIngestionSubmission({
    ...validSubmission,
    assets: [{ ...validSubmission.assets[0], clientDraftId: 'missing' }],
  });
  assert.equal(invalid.success, false);
  if (!invalid.success) assert.ok(invalid.issues.some((issue) => issue.code === 'reference'));
});

test('ingestion v1 拒绝未知字段、超长标题和非 HTTP URL', () => {
  const invalid = validateIngestionSubmission({
    ...validSubmission,
    unexpected: true,
    drafts: [
      {
        ...validSubmission.drafts[0],
        originalTitle: 'x'.repeat(501),
        originalUrl: 'file:///secret',
      },
    ],
  });
  assert.equal(invalid.success, false);
  if (!invalid.success) {
    assert.ok(invalid.issues.some((issue) => issue.code === 'additionalProperties'));
    assert.ok(invalid.issues.some((issue) => issue.code === 'maxLength'));
    assert.ok(invalid.issues.some((issue) => issue.code === 'pattern'));
  }
});

test('HMAC 签名绑定请求正文并限制时间偏差', () => {
  const input: AgentSignatureInput = {
    method: 'POST',
    path: '/api/agent/v1/ingest',
    timestamp: '2026-11-27T12:00:00.000Z',
    nonce: 'nonce-1',
    idempotencyKey: 'request-1',
    body: JSON.stringify(validSubmission),
  };
  const signature = createAgentSignature('test-secret', input);
  const now = new Date('2026-11-27T12:01:00.000Z');
  assert.equal(verifyAgentSignature('test-secret', input, signature, { now }), true);
  assert.equal(
    verifyAgentSignature('test-secret', { ...input, body: '{}' }, signature, { now }),
    false,
  );
  assert.equal(
    verifyAgentSignature('test-secret', input, signature, {
      now: new Date('2026-11-27T12:10:00.000Z'),
    }),
    false,
  );
});

test('SSRF 初筛与 DNS 复核拒绝本机、私网和元数据地址', () => {
  assert.equal(validateExternalHttpUrl('https://example.com/news').ok, true);
  assert.equal(validateExternalHttpUrl('http://127.0.0.1/admin').ok, false);
  assert.equal(validateExternalHttpUrl('http://[::ffff:127.0.0.1]/').ok, false);
  assert.equal(validateExternalHttpUrl('http://169.254.169.254/latest/meta-data').ok, false);
  assert.equal(validateExternalHttpUrl('https://user@example.com/').ok, false);
  assert.equal(validateExternalHttpUrl('https://example.com:444/').ok, false);
  assert.equal(validateResolvedExternalAddresses('example.com', ['93.184.216.34']).ok, true);
  assert.equal(validateResolvedExternalAddresses('example.com', ['10.0.0.1']).ok, false);
});

test('Agent 日志脱敏隐藏凭证及 URL 查询密钥', () => {
  assert.deepEqual(
    redactAgentLogValue({
      authorization: 'HMAC secret',
      nested: { token: 'abc', value: 'ok' },
      url: 'https://example.com/a?api_key=secret&item=1',
    }),
    {
      authorization: '[REDACTED]',
      nested: { token: '[REDACTED]', value: 'ok' },
      url: 'https://example.com/a?api_key=%5BREDACTED%5D&item=1',
    },
  );
});
