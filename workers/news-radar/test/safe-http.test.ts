import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SafeHttpClient,
  assertSafeHttpUrl,
  isPublicAddress,
  matchesPinnedAddress,
} from '#src/safe-http';
import type { AddressResolver, HttpTransport, HttpTransportRequest } from '#src/safe-http';

test('rejects local, credentialed, non-standard port, and private URLs before connecting', () => {
  assert.throws(() => assertSafeHttpUrl('http://localhost/feed'), /Local feed host/);
  assert.throws(() => assertSafeHttpUrl('http://127.0.0.1/feed'), /Private or reserved/);
  assert.throws(() => assertSafeHttpUrl('https://user:pass@example.com/feed'), /credentials/);
  assert.throws(() => assertSafeHttpUrl('https://example.com:8443/feed'), /standard/);
  assert.equal(isPublicAddress('93.184.216.34'), true);
  assert.equal(isPublicAddress('::ffff:127.0.0.1'), false);
  assert.equal(isPublicAddress('255.255.255.255'), false);
  assert.equal(matchesPinnedAddress('::ffff:93.184.216.34', '93.184.216.34'), true);
});

test('rejects a hostname when any A or AAAA answer is private', async () => {
  let transported = false;
  const client = new SafeHttpClient({
    maxRedirects: 2,
    maxResponseBytes: 1024,
    timeoutMs: 1000,
    userAgent: 'test',
    resolver: async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.2', family: 4 },
    ],
    transport: async () => {
      transported = true;
      throw new Error('must not connect');
    },
  });
  await assert.rejects(() => client.get('https://example.com/feed'), /private or reserved/);
  assert.equal(transported, false);
});

test('revalidates every redirect and preserves conditional request headers', async () => {
  const resolutions: string[] = [];
  const requests: HttpTransportRequest[] = [];
  const resolver: AddressResolver = async (hostname) => {
    resolutions.push(hostname);
    return [{ address: hostname === 'feed.example.com' ? '93.184.216.34' : '1.1.1.1', family: 4 }];
  };
  const transport: HttpTransport = async (request) => {
    requests.push(request);
    if (requests.length === 1) {
      return {
        status: 302,
        headers: { location: 'https://cdn.example.com/feed.xml' },
        body: new Uint8Array(),
        url: request.url.toString(),
        remoteAddress: request.address.address,
      };
    }
    return {
      status: 304,
      headers: {} as Record<string, string>,
      body: new Uint8Array(),
      url: request.url.toString(),
      remoteAddress: request.address.address,
    };
  };
  const client = new SafeHttpClient({
    resolver,
    transport,
    maxRedirects: 2,
    maxResponseBytes: 1024,
    timeoutMs: 1000,
    userAgent: 'test',
  });
  const response = await client.get('https://feed.example.com/start', {
    etag: '"v1"',
    lastModified: 'Fri, 27 Nov 2026 00:00:00 GMT',
  });

  assert.equal(response.status, 304);
  assert.deepEqual(resolutions, ['feed.example.com', 'cdn.example.com']);
  assert.equal(requests[1].headers['if-none-match'], '"v1"');
  assert.equal(requests[1].headers['if-modified-since'], 'Fri, 27 Nov 2026 00:00:00 GMT');
});

test('blocks a redirect to a loopback literal before a second request', async () => {
  let requests = 0;
  const client = new SafeHttpClient({
    resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    transport: async (request) => {
      requests += 1;
      return {
        status: 302,
        headers: { location: 'http://127.0.0.1/metadata' },
        body: new Uint8Array(),
        url: request.url.toString(),
        remoteAddress: request.address.address,
      };
    },
    maxRedirects: 2,
    maxResponseBytes: 1024,
    timeoutMs: 1000,
    userAgent: 'test',
  });
  await assert.rejects(() => client.get('https://example.com/feed'), /Private or reserved/);
  assert.equal(requests, 1);
});

test('uses image Accept, timeout, and byte limits without weakening DNS pinning', async () => {
  let captured: HttpTransportRequest | undefined;
  const client = new SafeHttpClient({
    resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    transport: async (request) => {
      captured = request;
      return {
        status: 200,
        headers: { 'content-type': 'text/plain' },
        body: new Uint8Array([0xff, 0xd8, 0xff]),
        url: request.url.toString(),
        remoteAddress: request.address.address,
      };
    },
    maxRedirects: 3,
    maxResponseBytes: 20 * 1024 * 1024,
    timeoutMs: 60_000,
    userAgent: 'test',
  });
  const response = await client.get('https://images.example.com/photo', {
    accept: 'image/jpeg, image/png',
    maxResponseBytes: 1024,
    timeoutMs: 5000,
  });
  assert.equal(response.status, 200);
  assert.equal(captured?.headers.accept, 'image/jpeg, image/png');
  assert.equal(captured?.maxResponseBytes, 1024);
  assert.equal(captured?.timeoutMs, 5000);
  assert.equal(captured?.address.address, '93.184.216.34');
});

test('does not allow a per-request byte limit to exceed the client hard cap', async () => {
  let captured: HttpTransportRequest | undefined;
  const client = new SafeHttpClient({
    resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    transport: async (request) => {
      captured = request;
      return {
        status: 200,
        headers: {},
        body: new Uint8Array(),
        url: request.url.toString(),
        remoteAddress: request.address.address,
      };
    },
    maxRedirects: 3,
    maxResponseBytes: 1024,
    timeoutMs: 1000,
    userAgent: 'test',
  });
  await client.get('https://images.example.com/photo', { maxResponseBytes: 2048 });
  assert.equal(captured?.maxResponseBytes, 1024);
});
