import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PresignedUploader } from '#src/presigned-upload';
import { openVerifiedCandidate } from '#src/secure-cache';

const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('candidate')]);
const sha256 = createHash('sha256').update(png).digest('hex');

async function withCandidate(
  run: (file: Awaited<ReturnType<typeof openVerifiedCandidate>>) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-upload-'));
  const cacheRoot = join(directory, 'cache');
  mkdirSync(cacheRoot);
  writeFileSync(join(cacheRoot, 'candidate.png'), png);
  const file = await openVerifiedCandidate(cacheRoot, 'candidate.png', {
    mimeType: 'image/png',
    fileSize: png.length,
    sha256,
  });
  try {
    await run(file);
  } finally {
    await file.handle.close().catch(() => undefined);
    rmSync(directory, { recursive: true, force: true });
  }
}

test('PUTs the verified file with every required header and redirect disabled', async () => {
  await withCandidate(async (file) => {
    const captured: Array<{ url: string; init: RequestInit; body: Buffer }> = [];
    const uploader = new PresignedUploader(1000, (async (
      input: URL | RequestInfo,
      init?: RequestInit,
    ) => {
      const chunks: Buffer[] = [];
      const stream = init?.body as unknown as AsyncIterable<Uint8Array>;
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      captured.push({ url: String(input), init: init ?? {}, body: Buffer.concat(chunks) });
      return new Response('', { status: 200 });
    }) as typeof fetch);
    await uploader.upload(file, {
      uploadUrl: 'https://uploads.example.test/object?signature=test',
      requiredHeaders: {
        'content-type': 'image/png',
        'content-length': String(png.length),
        'x-amz-meta-sha256': sha256,
        'x-amz-checksum-algorithm': 'SHA256',
      },
    });

    const request = captured[0];
    assert.ok(request);
    assert.equal(request.url, 'https://uploads.example.test/object?signature=test');
    assert.equal(request.init.method, 'PUT');
    assert.equal(request.init.redirect, 'manual');
    const headers = new Headers(request.init.headers);
    assert.equal(headers.get('content-type'), 'image/png');
    assert.equal(headers.get('content-length'), String(png.length));
    assert.equal(headers.get('x-amz-meta-sha256'), sha256);
    assert.equal(headers.get('x-amz-checksum-algorithm'), 'SHA256');
    assert.deepEqual(request.body, png);
  });
});

test('does not follow an untrusted presigned upload redirect', async () => {
  await withCandidate(async (file) => {
    let requests = 0;
    const uploader = new PresignedUploader(1000, (async () => {
      requests += 1;
      return new Response('', { status: 307, headers: { location: 'https://other.test/' } });
    }) as typeof fetch);
    await assert.rejects(
      () =>
        uploader.upload(file, {
          uploadUrl: 'https://uploads.example.test/object',
          requiredHeaders: {
            'content-type': 'image/png',
            'content-length': String(png.length),
            'x-amz-meta-sha256': sha256,
          },
        }),
      /redirect/,
    );
    assert.equal(requests, 1);
  });
});
