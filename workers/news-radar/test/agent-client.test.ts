import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';

import { AgentClient, createCanonicalRequest } from '#src/agent-client';

test('signs the exact body and sends the required Agent headers', async () => {
  let captured: { url: string; init: RequestInit } | undefined;
  const fetchMock = (async (input: URL | RequestInfo, init?: RequestInit) => {
    captured = { url: String(input), init: init ?? {} };
    return new Response(JSON.stringify({ accepted: true }), { status: 200 });
  }) as typeof fetch;
  const client = new AgentClient(
    {
      baseUrl: 'https://example.test',
      ingestPath: '/api/agent/v1/ingest',
      keyId: 'key-1',
      secret: 'secret-1',
      timeoutMs: 1000,
    },
    fetchMock,
  );
  const timestamp = new Date('2026-11-27T02:00:00.000Z');
  const result = await client.submit<{ accepted: boolean }>(
    { schemaVersion: '1.0' },
    { idempotencyKey: 'request-1', nonce: '12345678-1234-1234-1234-123456789012', timestamp },
  );

  assert.equal(result.accepted, true);
  assert.equal(captured?.url, 'https://example.test/api/agent/v1/ingest');
  const headers = new Headers(captured?.init.headers);
  assert.equal(headers.get('x-agent-key-id'), 'key-1');
  assert.equal(headers.get('idempotency-key'), 'request-1');
  const body = String(captured?.init.body);
  const canonical = createCanonicalRequest({
    method: 'POST',
    path: '/api/agent/v1/ingest',
    timestamp: timestamp.toISOString(),
    nonce: '12345678-1234-1234-1234-123456789012',
    idempotencyKey: 'request-1',
    body,
  });
  assert.equal(
    headers.get('x-agent-signature'),
    createHmac('sha256', 'secret-1').update(canonical).digest('hex'),
  );
});

test('rejects insecure non-loopback Agent URLs', () => {
  assert.throws(
    () =>
      new AgentClient({
        baseUrl: 'http://example.test',
        ingestPath: '/api/agent/v1/ingest',
        keyId: 'key',
        secret: 'secret',
        timeoutMs: 1000,
      }),
    /HTTPS/,
  );
});
