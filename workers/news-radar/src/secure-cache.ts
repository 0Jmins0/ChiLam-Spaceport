import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export interface ExpectedCandidateFile {
  sha256: string;
  mimeType: string;
  fileSize: number;
}

export interface VerifiedCandidateFile {
  path: string;
  handle: FileHandle;
  size: number;
  sha256: string;
  mimeType: string;
}

function isContained(root: string, candidate: string): boolean {
  const value = relative(root, candidate);
  return value === '' || (!value.startsWith(`..${sep}`) && value !== '..' && !isAbsolute(value));
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? resolve(left).toLowerCase() === resolve(right).toLowerCase()
    : resolve(left) === resolve(right);
}

function assertOpaqueCacheKey(localCacheKey: string): string[] {
  const segments = localCacheKey.split('/');
  if (
    !localCacheKey ||
    localCacheKey.length > 500 ||
    localCacheKey.startsWith('/') ||
    localCacheKey.includes('\\') ||
    localCacheKey.includes(':') ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(localCacheKey) ||
    segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error('localCacheKey is not a valid opaque relative cache key');
  }
  return segments;
}

function detectMimeType(bytes: Uint8Array, expectedMimeType: string): string {
  const ascii = Buffer.from(bytes).toString('ascii');
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return 'image/png';
  }
  if (ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')) return 'image/gif';
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image/webp';
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WAVE') return 'audio/wav';
  if (ascii.startsWith('%PDF-')) return 'application/pdf';
  if (ascii.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) {
    return 'audio/mpeg';
  }
  if (ascii.startsWith('OggS')) {
    return expectedMimeType === 'audio/ogg' || expectedMimeType === 'video/ogg'
      ? expectedMimeType
      : 'application/ogg';
  }
  if (Buffer.from(bytes.subarray(0, 4)).equals(Buffer.from('1a45dfa3', 'hex'))) {
    return expectedMimeType === 'audio/webm' ? 'audio/webm' : 'video/webm';
  }
  if (ascii.slice(4, 8) === 'ftyp') {
    const brand = ascii.slice(8, 12);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (brand.startsWith('qt')) return 'video/quicktime';
    return expectedMimeType === 'audio/mp4' ? 'audio/mp4' : 'video/mp4';
  }
  const utf8 = Buffer.from(bytes)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  if (/^<svg(?:\s|>)/i.test(utf8)) return 'image/svg+xml';
  if (expectedMimeType === 'text/plain' && !bytes.includes(0)) return 'text/plain';
  return 'application/octet-stream';
}

async function assertNoLinks(root: string, segments: string[]): Promise<void> {
  const rootStats = await lstat(root);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw new Error('Configured cacheRoot must be a physical directory');
  }
  let current = root;
  for (const segment of segments) {
    current = resolve(current, segment);
    const stats = await lstat(current);
    if (stats.isSymbolicLink()) {
      throw new Error('Candidate cache path contains a symbolic link or reparse point');
    }
  }
}

export async function validateCacheRoot(cacheRoot: string): Promise<string> {
  const root = resolve(cacheRoot);
  const stats = await lstat(root);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error('Configured cacheRoot must be a physical directory');
  }
  const resolvedRoot = await realpath(root);
  if (!samePath(root, resolvedRoot)) {
    throw new Error('Configured cacheRoot cannot traverse a symbolic link or reparse point');
  }
  return root;
}

async function hashHandle(handle: FileHandle, size: number): Promise<string> {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, Math.max(1, size)));
  let position = 0;
  while (position < size) {
    const length = Math.min(buffer.length, size - position);
    const result = await handle.read(buffer, 0, length, position);
    if (result.bytesRead === 0) throw new Error('Candidate file changed while hashing');
    hash.update(buffer.subarray(0, result.bytesRead));
    position += result.bytesRead;
  }
  return hash.digest('hex');
}

export async function openVerifiedCandidate(
  cacheRoot: string,
  localCacheKey: string,
  expected: ExpectedCandidateFile,
): Promise<VerifiedCandidateFile> {
  const segments = assertOpaqueCacheKey(localCacheKey);
  const root = await validateCacheRoot(cacheRoot);
  const candidate = resolve(root, ...segments);
  if (!isContained(root, candidate)) throw new Error('Candidate cache path escaped cacheRoot');
  await assertNoLinks(root, segments);

  const [rootReal, candidateReal] = await Promise.all([realpath(root), realpath(candidate)]);
  if (!isContained(rootReal, candidateReal)) {
    throw new Error('Candidate cache path resolved outside cacheRoot');
  }

  const noFollow = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW;
  const handle = await open(candidate, constants.O_RDONLY | noFollow);
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new Error('Candidate cache entry is not a regular file');
    if (before.size !== expected.fileSize) {
      throw new Error('Candidate file size does not match the promotion command');
    }
    const signature = Buffer.alloc(Math.min(512, Math.max(1, before.size)));
    const signatureRead = await handle.read(signature, 0, signature.length, 0);
    const expectedMimeType = expected.mimeType.trim().toLowerCase();
    const detectedMimeType = detectMimeType(
      signature.subarray(0, signatureRead.bytesRead),
      expectedMimeType,
    );
    if (detectedMimeType !== expectedMimeType) {
      throw new Error('Candidate MIME type does not match the promotion command');
    }
    const digest = await hashHandle(handle, before.size);
    if (!/^[a-f0-9]{64}$/i.test(expected.sha256) || digest !== expected.sha256.toLowerCase()) {
      throw new Error('Candidate SHA-256 does not match the promotion command');
    }
    const after = await handle.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error('Candidate file changed during verification');
    }
    return {
      path: candidate,
      handle,
      size: before.size,
      sha256: digest,
      mimeType: detectedMimeType,
    };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}
