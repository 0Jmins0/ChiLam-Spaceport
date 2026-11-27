import { resolve4, resolve6 } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type AddressResolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface SafeHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  url: string;
  remoteAddress: string;
}

export interface HttpTransportRequest {
  url: URL;
  address: ResolvedAddress;
  headers: Record<string, string>;
  timeoutMs: number;
  maxResponseBytes: number;
}

export type HttpTransport = (request: HttpTransportRequest) => Promise<SafeHttpResponse>;

export interface SafeHttpClientOptions {
  resolver?: AddressResolver;
  transport?: HttpTransport;
  maxRedirects: number;
  maxResponseBytes: number;
  timeoutMs: number;
  userAgent: string;
}

export interface SafeHttpGetOptions {
  etag?: string | null;
  lastModified?: string | null;
  accept?: string;
  maxResponseBytes?: number;
  timeoutMs?: number;
}

const blockedIpv4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedIpv4.addSubnet(network, prefix, 'ipv4');
}

const blockedIpv6 = new BlockList();
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2002::', 16],
  ['3fff::', 20],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blockedIpv6.addSubnet(network, prefix, 'ipv6');
}

function stripIpv6Zone(address: string): string {
  const zone = address.indexOf('%');
  return zone === -1 ? address : address.slice(0, zone);
}

function mappedIpv4(address: string): string | null {
  const normalized = stripIpv6Zone(address).toLowerCase();
  if (!normalized.startsWith('::ffff:')) return null;
  const suffix = normalized.slice('::ffff:'.length);
  if (isIP(suffix) === 4) return suffix;
  const parts = suffix.split(':');
  if (parts.length !== 2) return null;
  const high = Number.parseInt(parts[0], 16);
  const low = Number.parseInt(parts[1], 16);
  if (!Number.isFinite(high) || !Number.isFinite(low)) return null;
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

export function isPublicAddress(value: string): boolean {
  const address = stripIpv6Zone(value);
  const mapped = mappedIpv4(address);
  if (mapped) return !blockedIpv4.check(mapped, 'ipv4');
  const family = isIP(address);
  if (family === 4) return !blockedIpv4.check(address, 'ipv4');
  if (family === 6) return !blockedIpv6.check(address, 'ipv6');
  return false;
}

export function assertSafeHttpUrl(value: string | URL): URL {
  const url = value instanceof URL ? new URL(value) : new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Feed URL must use HTTP(S)');
  }
  if (url.username || url.password) throw new Error('Feed URL credentials are not allowed');
  if (
    (url.protocol === 'http:' && url.port && url.port !== '80') ||
    (url.protocol === 'https:' && url.port && url.port !== '443')
  ) {
    throw new Error('Feed URL must use the standard HTTP(S) port');
  }
  const hostname = url.hostname.replace(/\.$/, '').toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new Error('Local feed host is not allowed');
  }
  if (isIP(hostname) && !isPublicAddress(hostname)) {
    throw new Error('Private or reserved feed address is not allowed');
  }
  url.hostname = hostname;
  return url;
}

export const resolveAddresses: AddressResolver = async (hostname) => {
  if (isIP(hostname) === 4) return [{ address: hostname, family: 4 }];
  if (isIP(hostname) === 6) return [{ address: hostname, family: 6 }];

  const tolerateMissing = (error: unknown): string[] => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENODATA' || code === 'ENOTFOUND') return [];
    throw error;
  };
  const [ipv4, ipv6] = await Promise.all([
    resolve4(hostname).catch(tolerateMissing),
    resolve6(hostname).catch(tolerateMissing),
  ]);
  return [
    ...ipv4.map((address): ResolvedAddress => ({ address, family: 4 })),
    ...ipv6.map((address): ResolvedAddress => ({ address, family: 6 })),
  ];
};

function normalizeRemoteAddress(address: string): string {
  return mappedIpv4(address) ?? stripIpv6Zone(address).toLowerCase();
}

export function matchesPinnedAddress(remoteAddress: string, pinnedAddress: string): boolean {
  const remote = normalizeRemoteAddress(remoteAddress);
  const pinned = normalizeRemoteAddress(pinnedAddress);
  const family = isIP(pinned);
  if (family === 0 || isIP(remote) !== family) return false;
  const exact = new BlockList();
  exact.addAddress(pinned, family === 4 ? 'ipv4' : 'ipv6');
  return exact.check(remote, family === 4 ? 'ipv4' : 'ipv6');
}

function normalizedHeaders(
  headers: import('node:http').IncomingHttpHeaders,
): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    output[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  }
  return output;
}

export const nodeHttpTransport: HttpTransport = async (input) =>
  new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const request = input.url.protocol === 'https:' ? httpsRequest : httpRequest;
    const lookup = ((
      _hostname: string,
      _options: unknown,
      callback: (error: NodeJS.ErrnoException | null, address: string, family: number) => void,
    ) => callback(null, input.address.address, input.address.family)) as LookupFunction;
    const req = request(
      input.url,
      {
        method: 'GET',
        headers: input.headers,
        lookup,
        timeout: input.timeoutMs,
      },
      (response) => {
        response.once('error', fail);
        const remoteAddress = response.socket.remoteAddress;
        if (!remoteAddress || !matchesPinnedAddress(remoteAddress, input.address.address)) {
          const error = new Error('Connected address did not match the pinned DNS result');
          fail(error);
          response.destroy(error);
          return;
        }

        const encoding = String(response.headers['content-encoding'] ?? '').toLowerCase();
        const declaredLength = Number(response.headers['content-length']);
        if (Number.isFinite(declaredLength) && declaredLength > input.maxResponseBytes) {
          const error = new Error('HTTP response exceeded the configured size limit');
          fail(error);
          response.destroy(error);
          return;
        }
        let stream: NodeJS.ReadableStream = response;
        if (encoding === 'gzip' || encoding === 'x-gzip') stream = response.pipe(createGunzip());
        else if (encoding === 'deflate') stream = response.pipe(createInflate());
        else if (encoding === 'br') stream = response.pipe(createBrotliDecompress());
        else if (encoding && encoding !== 'identity') {
          const error = new Error(`Unsupported content encoding: ${encoding}`);
          fail(error);
          response.destroy(error);
          return;
        }

        const chunks: Buffer[] = [];
        let size = 0;
        stream.on('data', (chunk: Buffer | string) => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buffer.length;
          if (size > input.maxResponseBytes) {
            const error = new Error('HTTP response exceeded the configured size limit');
            fail(error);
            response.destroy(error);
            return;
          }
          chunks.push(buffer);
        });
        stream.once('error', fail);
        stream.once('end', () => {
          if (settled) return;
          settled = true;
          resolve({
            status: response.statusCode ?? 0,
            headers: normalizedHeaders(response.headers),
            body: Buffer.concat(chunks),
            url: input.url.toString(),
            remoteAddress,
          });
        });
      },
    );
    req.once('timeout', () => req.destroy(new Error('Feed request timed out')));
    req.once('error', fail);
    req.end();
  });

export class SafeHttpClient {
  private readonly resolver: AddressResolver;
  private readonly transport: HttpTransport;
  private readonly options: SafeHttpClientOptions;

  constructor(options: SafeHttpClientOptions) {
    this.options = options;
    this.resolver = options.resolver ?? resolveAddresses;
    this.transport = options.transport ?? nodeHttpTransport;
  }

  async get(value: string, requestOptions: SafeHttpGetOptions = {}): Promise<SafeHttpResponse> {
    let url = assertSafeHttpUrl(value);
    for (let redirectCount = 0; redirectCount <= this.options.maxRedirects; redirectCount += 1) {
      const addresses = await this.resolver(url.hostname);
      if (addresses.length === 0) throw new Error(`Feed host did not resolve: ${url.hostname}`);
      if (addresses.some(({ address }) => !isPublicAddress(address))) {
        throw new Error(`Feed host resolved to a private or reserved address: ${url.hostname}`);
      }
      const address = addresses[0];
      const headers: Record<string, string> = {
        accept:
          requestOptions.accept ??
          'application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9',
        'accept-encoding': 'gzip, deflate, br',
        'user-agent': this.options.userAgent,
      };
      if (requestOptions.etag) headers['if-none-match'] = requestOptions.etag;
      if (requestOptions.lastModified) {
        headers['if-modified-since'] = requestOptions.lastModified;
      }
      const response = await this.transport({
        url,
        address,
        headers,
        timeoutMs: requestOptions.timeoutMs ?? this.options.timeoutMs,
        maxResponseBytes: Math.min(
          requestOptions.maxResponseBytes ?? this.options.maxResponseBytes,
          this.options.maxResponseBytes,
        ),
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.location;
      if (!location) throw new Error('Feed redirect did not include a Location header');
      if (redirectCount === this.options.maxRedirects) {
        throw new Error('Feed redirect limit exceeded');
      }
      url = assertSafeHttpUrl(new URL(location, url));
    }
    throw new Error('Feed redirect limit exceeded');
  }
}
