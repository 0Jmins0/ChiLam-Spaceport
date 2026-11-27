import type { VerifiedCandidateFile } from '#src/secure-cache';

export interface PresignedUploadCommand {
  uploadUrl: string;
  requiredHeaders: Record<string, string>;
}

type FetchLike = typeof fetch;

function assertUploadUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:') throw new Error('Presigned upload URL must use HTTPS');
  if (url.username || url.password)
    throw new Error('Presigned upload URL cannot contain credentials');
  return url;
}

function requiredHeader(headers: Headers, name: string): string {
  const value = headers.get(name);
  if (!value) throw new Error(`Presigned upload is missing required header: ${name}`);
  return value;
}

export class PresignedUploader {
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(timeoutMs: number, fetchImpl: FetchLike = fetch) {
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  async upload(file: VerifiedCandidateFile, command: PresignedUploadCommand): Promise<void> {
    const url = assertUploadUrl(command.uploadUrl);
    const headers = new Headers(command.requiredHeaders);
    if (requiredHeader(headers, 'content-type').toLowerCase() !== file.mimeType) {
      throw new Error('Presigned content-type does not match the verified candidate');
    }
    if (requiredHeader(headers, 'content-length') !== String(file.size)) {
      throw new Error('Presigned content-length does not match the verified candidate');
    }
    if (requiredHeader(headers, 'x-amz-meta-sha256').toLowerCase() !== file.sha256) {
      throw new Error('Presigned SHA-256 metadata does not match the verified candidate');
    }
    const current = await file.handle.stat();
    if (!current.isFile() || current.size !== file.size) {
      throw new Error('Candidate file changed before upload');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref();
    const body = file.handle.createReadStream({ start: 0, autoClose: false });
    try {
      const init = {
        method: 'PUT',
        headers,
        body: body as unknown as BodyInit,
        redirect: 'manual',
        signal: controller.signal,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' };
      const response = await this.fetchImpl(url, init);
      if (response.status >= 300 && response.status < 400) {
        throw new Error('Presigned upload redirect was rejected');
      }
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Presigned upload HTTP ${response.status}: ${text.slice(0, 500)}`);
      }
    } finally {
      clearTimeout(timer);
      body.destroy();
    }
  }
}
