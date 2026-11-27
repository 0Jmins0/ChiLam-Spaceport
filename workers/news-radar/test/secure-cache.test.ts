import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { cacheCandidateImage, inspectImage, openVerifiedCandidate } from '#src/secure-cache';

const png = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.from('0000000d4948445200000001000000010806000000', 'hex'),
]);

function digest(value: Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-cache-'));
  const cacheRoot = join(directory, 'private-cache');
  mkdirSync(join(cacheRoot, 'assets'), { recursive: true });
  const file = join(cacheRoot, 'assets', 'candidate.png');
  writeFileSync(file, png);
  return { directory, cacheRoot, file };
}

test('opens a verified regular file inside cacheRoot', async () => {
  const value = fixture();
  try {
    const verified = await openVerifiedCandidate(value.cacheRoot, 'assets/candidate.png', {
      mimeType: 'image/png',
      fileSize: png.length,
      sha256: digest(png),
    });
    assert.equal(verified.size, png.length);
    assert.equal(verified.mimeType, 'image/png');
    await verified.handle.close();
  } finally {
    rmSync(value.directory, { recursive: true, force: true });
  }
});

test('rejects traversal, absolute, drive, and backslash cache keys', async () => {
  const value = fixture();
  try {
    for (const key of [
      '../candidate.png',
      'assets/../candidate.png',
      '/candidate.png',
      'C:/candidate.png',
      'assets\\candidate.png',
    ]) {
      await assert.rejects(
        () =>
          openVerifiedCandidate(value.cacheRoot, key, {
            mimeType: 'image/png',
            fileSize: png.length,
            sha256: digest(png),
          }),
        /opaque relative cache key/,
        key,
      );
    }
  } finally {
    rmSync(value.directory, { recursive: true, force: true });
  }
});

test('rejects symbolic-link or reparse-point path components', async (context) => {
  const value = fixture();
  const outside = join(value.directory, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'candidate.png'), png);
  try {
    try {
      symlinkSync(
        outside,
        join(value.cacheRoot, 'linked'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    } catch (error) {
      context.skip(`Symbolic links unavailable: ${error instanceof Error ? error.message : error}`);
      return;
    }
    await assert.rejects(
      () =>
        openVerifiedCandidate(value.cacheRoot, 'linked/candidate.png', {
          mimeType: 'image/png',
          fileSize: png.length,
          sha256: digest(png),
        }),
      /symbolic link or reparse point/,
    );
  } finally {
    rmSync(value.directory, { recursive: true, force: true });
  }
});

test('rejects cacheRoot itself when it resolves through a link or reparse point', async (context) => {
  const value = fixture();
  const linkedRoot = join(value.directory, 'linked-root');
  try {
    try {
      symlinkSync(value.cacheRoot, linkedRoot, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      context.skip(`Symbolic links unavailable: ${error instanceof Error ? error.message : error}`);
      return;
    }
    await assert.rejects(
      () =>
        openVerifiedCandidate(linkedRoot, 'assets/candidate.png', {
          mimeType: 'image/png',
          fileSize: png.length,
          sha256: digest(png),
        }),
      /physical directory|symbolic link or reparse point/,
    );
  } finally {
    rmSync(value.directory, { recursive: true, force: true });
  }
});

test('rejects exact size, hash, and MIME mismatches', async () => {
  const value = fixture();
  try {
    await assert.rejects(
      () =>
        openVerifiedCandidate(value.cacheRoot, 'assets/candidate.png', {
          mimeType: 'image/png',
          fileSize: png.length + 1,
          sha256: digest(png),
        }),
      /size/,
    );
    await assert.rejects(
      () =>
        openVerifiedCandidate(value.cacheRoot, 'assets/candidate.png', {
          mimeType: 'image/jpeg',
          fileSize: png.length,
          sha256: digest(png),
        }),
      /MIME/,
    );
    await assert.rejects(
      () =>
        openVerifiedCandidate(value.cacheRoot, 'assets/candidate.png', {
          mimeType: 'image/png',
          fileSize: png.length,
          sha256: '0'.repeat(64),
        }),
      /SHA-256/,
    );
  } finally {
    rmSync(value.directory, { recursive: true, force: true });
  }
});

test('extracts dimensions from common image formats using file structure', () => {
  const jpeg = Buffer.from('ffd8ffc00011080002000303011100021100031100ffd9', 'hex');
  const gif = Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.from([3, 0, 2, 0])]);
  const webp = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([22, 0, 0, 0]),
    Buffer.from('WEBPVP8X', 'ascii'),
    Buffer.from([10, 0, 0, 0]),
    Buffer.from([0, 0, 0, 0, 2, 0, 0, 1, 0, 0]),
  ]);
  assert.deepEqual(inspectImage(jpeg), { mimeType: 'image/jpeg', width: 3, height: 2 });
  assert.deepEqual(inspectImage(gif), { mimeType: 'image/gif', width: 3, height: 2 });
  assert.deepEqual(inspectImage(webp), { mimeType: 'image/webp', width: 3, height: 2 });
  assert.deepEqual(inspectImage(png), { mimeType: 'image/png', width: 1, height: 1 });
});

test('rejects zero and over-50000 image dimensions before caching', () => {
  const zero = Buffer.from(png);
  zero.writeUInt32BE(0, 16);
  assert.throws(() => inspectImage(zero), /dimensions are invalid/);
  const excessive = Buffer.from(png);
  excessive.writeUInt32BE(50_001, 16);
  assert.throws(() => inspectImage(excessive), /supported limit/);
});

test('writes content-addressed images atomically under an opaque relative key', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-cache-write-'));
  const cacheRoot = join(directory, 'private-cache');
  mkdirSync(cacheRoot, { recursive: true });
  try {
    const first = await cacheCandidateImage(cacheRoot, png);
    const second = await cacheCandidateImage(cacheRoot, png);
    assert.equal(first.localCacheKey, second.localCacheKey);
    assert.match(first.localCacheKey, /^assets\/[a-f0-9]{2}\/[a-f0-9]{64}\.png$/);
    assert.equal(first.sha256, digest(png));
    assert.equal(first.width, 1);
    assert.equal(first.height, 1);
    const verified = await openVerifiedCandidate(cacheRoot, first.localCacheKey, first);
    await verified.handle.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('refuses a linked cache parent before creating any child directory', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'news-radar-cache-parent-'));
  const cacheRoot = join(directory, 'private-cache');
  const outside = join(directory, 'outside');
  mkdirSync(cacheRoot);
  mkdirSync(outside);
  try {
    try {
      symlinkSync(
        outside,
        join(cacheRoot, 'assets'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    } catch (error) {
      context.skip(`Symbolic links unavailable: ${error instanceof Error ? error.message : error}`);
      return;
    }
    await assert.rejects(
      () => cacheCandidateImage(cacheRoot, png),
      /symbolic link or reparse point/,
    );
    assert.equal(existsSync(join(outside, digest(png).slice(0, 2))), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
