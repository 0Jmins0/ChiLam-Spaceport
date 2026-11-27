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

test('signs GET command polls with an empty body and fresh replay headers', async () => {
  const captured: Array<{ url: string; init: RequestInit }> = [];
  const fetchMock = (async (input: URL | RequestInfo, init?: RequestInit) => {
    captured.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({ data: { command: null } }), { status: 200 });
  }) as typeof fetch;
  const client = new AgentClient(
    {
      baseUrl: 'https://example.test',
      ingestPath: '/api/agent/v1/ingest',
      commandsPath: '/api/agent/v1/commands',
      keyId: 'key-1',
      secret: 'secret-1',
      timeoutMs: 1000,
    },
    fetchMock,
  );
  const timestamp = new Date('2026-11-27T06:00:00.000Z');
  await client.pollCommands({
    timestamp,
    nonce: '11111111-1111-1111-1111-111111111111',
    idempotencyKey: 'poll-1',
  });
  await client.pollCommands();

  assert.equal(captured[0].url, 'https://example.test/api/agent/v1/commands');
  assert.equal(captured[0].init.method, 'GET');
  assert.equal(captured[0].init.body, undefined);
  const first = new Headers(captured[0].init.headers);
  const second = new Headers(captured[1].init.headers);
  assert.equal(first.get('idempotency-key'), 'poll-1');
  assert.equal(
    first.get('x-agent-signature'),
    createHmac('sha256', 'secret-1')
      .update(
        createCanonicalRequest({
          method: 'GET',
          path: '/api/agent/v1/commands',
          timestamp: timestamp.toISOString(),
          nonce: '11111111-1111-1111-1111-111111111111',
          idempotencyKey: 'poll-1',
          body: '',
        }),
      )
      .digest('hex'),
  );
  assert.notEqual(second.get('x-agent-nonce'), first.get('x-agent-nonce'));
  assert.notEqual(second.get('idempotency-key'), first.get('idempotency-key'));
});

test('signs asset completion against the encoded dynamic path', async () => {
  let captured: { url: string; init: RequestInit } | undefined;
  const client = new AgentClient(
    {
      baseUrl: 'https://example.test',
      ingestPath: '/api/agent/v1/ingest',
      assetCompletePathTemplate: '/api/agent/v1/assets/{id}/complete',
      keyId: 'key-1',
      secret: 'secret-1',
      timeoutMs: 1000,
    },
    (async (input: URL | RequestInfo, init?: RequestInit) => {
      captured = { url: String(input), init: init ?? {} };
      return new Response(JSON.stringify({ data: { duplicate: false } }), { status: 200 });
    }) as typeof fetch,
  );
  await client.completeAsset(
    'asset id',
    {
      success: false,
      objectKey: 'objects/a.jpg',
      leaseExpiresAt: '2026-11-27T06:45:00.000Z',
      error: 'failed',
    },
    {
      timestamp: new Date('2026-11-27T06:30:00.000Z'),
      nonce: '22222222-2222-2222-2222-222222222222',
      idempotencyKey: 'complete-1',
    },
  );
  assert.equal(captured?.url, 'https://example.test/api/agent/v1/assets/asset%20id/complete');
  assert.equal(captured?.init.method, 'POST');
  assert.match(String(captured?.init.body), /"success":false/);
  assert.match(String(captured?.init.body), /"leaseExpiresAt":"2026-11-27T06:45:00.000Z"/);
});

test('signs asset acquisition completion against its independent path', async () => {
  let captured: { url: string; init: RequestInit } | undefined;
  const client = new AgentClient(
    {
      baseUrl: 'https://example.test',
      ingestPath: '/api/agent/v1/ingest',
      assetAcquirePathTemplate: '/api/agent/v1/assets/{id}/acquire',
      keyId: 'key-1',
      secret: 'secret-1',
      timeoutMs: 1000,
    },
    (async (input: URL | RequestInfo, init?: RequestInit) => {
      captured = { url: String(input), init: init ?? {} };
      return new Response(JSON.stringify({ data: { duplicate: false } }), { status: 200 });
    }) as typeof fetch,
  );
  await client.completeAssetAcquisition(
    'asset id',
    {
      success: false,
      leaseExpiresAt: '2026-11-27T06:45:00.000Z',
      error: 'download failed',
    },
    {
      timestamp: new Date('2026-11-27T06:30:00.000Z'),
      nonce: '33333333-3333-3333-3333-333333333333',
      idempotencyKey: 'acquire-1',
    },
  );
  assert.equal(captured?.url, 'https://example.test/api/agent/v1/assets/asset%20id/acquire');
  assert.equal(new Headers(captured?.init.headers).get('idempotency-key'), 'acquire-1');
  assert.match(String(captured?.init.body), /"success":false/);
});

test('rejects invalid dynamic asset path templates', () => {
  assert.throws(
    () =>
      new AgentClient({
        baseUrl: 'https://example.test',
        ingestPath: '/api/agent/v1/ingest',
        assetAcquirePathTemplate: '/api/agent/v1/assets/acquire',
        keyId: 'key',
        secret: 'secret',
        timeoutMs: 1000,
      }),
    /assetAcquirePathTemplate/,
  );
});

test('signs config reads and heartbeat posts with independent replay values', async () => {
  const captured: Array<{ url: string; init: RequestInit }> = [];
  const client = new AgentClient(
    {
      baseUrl: 'https://example.test',
      ingestPath: '/api/agent/v1/ingest',
      configPath: '/api/agent/v1/config',
      heartbeatPath: '/api/agent/v1/heartbeat',
      keyId: 'key-1',
      secret: 'secret-1',
      timeoutMs: 1000,
    },
    (async (input: URL | RequestInfo, init?: RequestInit) => {
      captured.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }) as typeof fetch,
  );

  await client.fetchConfig();
  await client.sendHeartbeat({ schemaVersion: 'heartbeat-v1' });

  assert.equal(captured[0].url, 'https://example.test/api/agent/v1/config');
  assert.equal(captured[0].init.method, 'GET');
  assert.equal(captured[0].init.body, undefined);
  assert.equal(captured[1].url, 'https://example.test/api/agent/v1/heartbeat');
  assert.equal(captured[1].init.method, 'POST');
  assert.equal(captured[1].init.body, '{"schemaVersion":"heartbeat-v1"}');
  const configHeaders = new Headers(captured[0].init.headers);
  const heartbeatHeaders = new Headers(captured[1].init.headers);
  assert.match(configHeaders.get('idempotency-key') ?? '', /^config-read:/);
  assert.match(heartbeatHeaders.get('idempotency-key') ?? '', /^heartbeat:/);
  assert.notEqual(configHeaders.get('x-agent-nonce'), heartbeatHeaders.get('x-agent-nonce'));
  assert.notEqual(
    configHeaders.get('x-agent-signature'),
    heartbeatHeaders.get('x-agent-signature'),
  );
});
