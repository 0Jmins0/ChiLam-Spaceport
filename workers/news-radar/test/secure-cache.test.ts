import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openVerifiedCandidate } from '#src/secure-cache';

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
