import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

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

export interface ImageMetadata {
  mimeType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  width: number;
  height: number;
}

export interface CachedCandidateImage extends ImageMetadata {
  localCacheKey: string;
  sha256: string;
  fileSize: number;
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

function validDimensions(width: number, height: number): { width: number; height: number } {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error('Image dimensions are invalid');
  }
  if (width > 50_000 || height > 50_000) {
    throw new Error('Image dimensions exceed the supported limit');
  }
  return { width, height };
}

function jpegDimensions(bytes: Buffer): { width: number; height: number } {
  let offset = 2;
  const sofMarkers = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
  ]);
  while (offset + 3 < bytes.length) {
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;
    const marker = bytes[offset];
    offset += 1;
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }
    if (offset + 1 >= bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (sofMarkers.has(marker)) {
      if (length < 7) break;
      return validDimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
    }
    offset += length;
  }
  throw new Error('JPEG dimensions could not be verified');
}

function readUInt24LE(bytes: Buffer, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function webpDimensions(bytes: Buffer): { width: number; height: number } {
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const data = offset + 8;
    if (data + size > bytes.length) break;
    if (type === 'VP8X' && size >= 10) {
      return validDimensions(readUInt24LE(bytes, data + 4) + 1, readUInt24LE(bytes, data + 7) + 1);
    }
    if (type === 'VP8L' && size >= 5 && bytes[data] === 0x2f) {
      const b0 = bytes[data + 1];
      const b1 = bytes[data + 2];
      const b2 = bytes[data + 3];
      const b3 = bytes[data + 4];
      return validDimensions(
        1 + b0 + ((b1 & 0x3f) << 8),
        1 + (b1 >> 6) + (b2 << 2) + ((b3 & 0x0f) << 10),
      );
    }
    if (
      type === 'VP8 ' &&
      size >= 10 &&
      bytes[data + 3] === 0x9d &&
      bytes[data + 4] === 0x01 &&
      bytes[data + 5] === 0x2a
    ) {
      return validDimensions(
        bytes.readUInt16LE(data + 6) & 0x3fff,
        bytes.readUInt16LE(data + 8) & 0x3fff,
      );
    }
    offset = data + size + (size % 2);
  }
  throw new Error('WebP dimensions could not be verified');
}

export function inspectImage(bytes: Uint8Array): ImageMetadata {
  const buffer = Buffer.from(bytes);
  const mimeType = detectMimeType(buffer.subarray(0, 512), 'application/octet-stream');
  if (mimeType === 'image/png') {
    if (buffer.length < 24 || buffer.toString('ascii', 12, 16) !== 'IHDR') {
      throw new Error('PNG dimensions could not be verified');
    }
    return { mimeType, ...validDimensions(buffer.readUInt32BE(16), buffer.readUInt32BE(20)) };
  }
  if (mimeType === 'image/gif') {
    if (buffer.length < 10) throw new Error('GIF dimensions could not be verified');
    return { mimeType, ...validDimensions(buffer.readUInt16LE(6), buffer.readUInt16LE(8)) };
  }
  if (mimeType === 'image/jpeg') return { mimeType, ...jpegDimensions(buffer) };
  if (mimeType === 'image/webp') return { mimeType, ...webpDimensions(buffer) };
  throw new Error('Downloaded file is not a supported image');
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

async function validatePhysicalDirectory(root: string, directory: string): Promise<void> {
  if (!isContained(root, directory)) throw new Error('Candidate cache directory escaped cacheRoot');
  const rootReal = await realpath(root);
  const directoryReal = await realpath(directory);
  if (!isContained(rootReal, directoryReal)) {
    throw new Error('Candidate cache directory resolved outside cacheRoot');
  }
  const pathSegments = relative(root, directory).split(sep).filter(Boolean);
  await assertNoLinks(root, pathSegments);
}

async function ensurePhysicalDirectory(root: string, segments: string[]): Promise<string> {
  const rootReal = await realpath(root);
  let current = root;
  for (const segment of segments) {
    current = resolve(current, segment);
    try {
      await mkdir(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const stats = await lstat(current);
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error('Candidate cache path contains a symbolic link or reparse point');
    }
    const currentReal = await realpath(current);
    if (!isContained(rootReal, currentReal)) {
      throw new Error('Candidate cache directory resolved outside cacheRoot');
    }
  }
  return current;
}

export async function cacheCandidateImage(
  cacheRoot: string,
  bytes: Uint8Array,
): Promise<CachedCandidateImage> {
  if (bytes.byteLength <= 0) throw new Error('Downloaded image is empty');
  const metadata = inspectImage(bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const extension = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
  }[metadata.mimeType];
  const localCacheKey = `assets/${sha256.slice(0, 2)}/${sha256}.${extension}`;
  const root = await validateCacheRoot(cacheRoot);
  const target = resolve(root, ...assertOpaqueCacheKey(localCacheKey));
  const parent = await ensurePhysicalDirectory(root, ['assets', sha256.slice(0, 2)]);
  if (parent !== dirname(target)) throw new Error('Candidate cache target is inconsistent');
  await validatePhysicalDirectory(root, parent);

  const temporary = resolve(parent, `.${sha256}.${randomUUID()}.tmp`);
  if (!isContained(root, temporary)) throw new Error('Temporary cache path escaped cacheRoot');
  const handle = await open(
    temporary,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
    0o600,
  );
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }

  try {
    await validatePhysicalDirectory(root, parent);
    await rename(temporary, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST' && code !== 'EPERM') {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    await unlink(temporary).catch(() => undefined);
  }

  const verified = await openVerifiedCandidate(root, localCacheKey, {
    sha256,
    mimeType: metadata.mimeType,
    fileSize: bytes.byteLength,
  });
  await verified.handle.close();
  return {
    localCacheKey,
    sha256,
    mimeType: metadata.mimeType,
    fileSize: bytes.byteLength,
    width: metadata.width,
    height: metadata.height,
  };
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
