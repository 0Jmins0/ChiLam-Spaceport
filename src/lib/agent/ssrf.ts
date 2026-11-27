import { isIP } from 'node:net';

export type ExternalUrlRejectionCode =
  | 'INVALID_URL'
  | 'UNSUPPORTED_PROTOCOL'
  | 'USERINFO_NOT_ALLOWED'
  | 'PORT_NOT_ALLOWED'
  | 'HOSTNAME_NOT_ALLOWED'
  | 'IP_ADDRESS_NOT_ALLOWED';

export type ExternalUrlValidationResult =
  | {
      ok: true;
      url: URL;
      hostname: string;
      requiresDnsResolution: boolean;
    }
  | {
      ok: false;
      code: ExternalUrlRejectionCode;
      reason: string;
    };

export type ResolvedAddressValidationResult =
  | { ok: true; addresses: string[] }
  | { ok: false; code: 'NO_DNS_RESULTS' | 'RESOLVED_ADDRESS_NOT_ALLOWED'; reason: string };

const METADATA_HOSTNAMES = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

const METADATA_IPV4 = new Set(['168.63.129.16', '169.254.169.254', '169.254.170.2']);

function normalizeHostname(hostname: string): string {
  const withoutBrackets =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  return withoutBrackets.toLowerCase().replace(/\.$/, '');
}

function parseIpv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;

  const octets = parts.map((part) => {
    if (!/^\d{1,3}$/.test(part)) return Number.NaN;
    return Number(part);
  });

  return octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)
    ? octets
    : null;
}

function isDisallowedIpv4(address: string): boolean {
  const octets = parseIpv4(address);
  if (!octets) return true;

  const [a, b, c] = octets;

  if (METADATA_IPV4.has(address)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;

  return false;
}

function parseIpv6(address: string): number[] | null {
  if (address.includes('%')) return null;

  let normalized = address.toLowerCase();
  const embeddedIpv4Match = normalized.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (embeddedIpv4Match) {
    const ipv4 = parseIpv4(embeddedIpv4Match[1]);
    if (!ipv4) return null;
    const replacement = `${((ipv4[0] << 8) | ipv4[1]).toString(16)}:${(
      (ipv4[2] << 8) |
      ipv4[3]
    ).toString(16)}`;
    normalized = normalized.slice(0, -embeddedIpv4Match[1].length) + replacement;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;

  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;

  const words = [...left, ...Array.from({ length: missing }, () => '0'), ...right].map((part) => {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return Number.NaN;
    return Number.parseInt(part, 16);
  });

  return words.length === 8 && words.every((word) => Number.isInteger(word)) ? words : null;
}

function hasPrefix(words: number[], prefix: number[], bits: number): boolean {
  let remaining = bits;
  for (let index = 0; remaining > 0; index += 1) {
    const comparedBits = Math.min(remaining, 16);
    const mask = comparedBits === 16 ? 0xffff : (0xffff << (16 - comparedBits)) & 0xffff;
    if ((words[index] & mask) !== (prefix[index] & mask)) return false;
    remaining -= comparedBits;
  }
  return true;
}

function isDisallowedIpv6(address: string): boolean {
  const words = parseIpv6(address);
  if (!words) return true;

  const allZero = words.every((word) => word === 0);
  const loopback = words.slice(0, 7).every((word) => word === 0) && words[7] === 1;
  if (allZero || loopback) return true;

  // Reject IPv4-compatible and IPv4-mapped forms. The underlying IPv4 must never
  // bypass the IPv4 policy through an IPv6 textual representation.
  if (words.slice(0, 5).every((word) => word === 0) && (words[5] === 0 || words[5] === 0xffff)) {
    return true;
  }

  if (hasPrefix(words, [0xfc00, 0, 0, 0, 0, 0, 0, 0], 7)) return true;
  if (hasPrefix(words, [0xfe80, 0, 0, 0, 0, 0, 0, 0], 10)) return true;
  if (hasPrefix(words, [0xfec0, 0, 0, 0, 0, 0, 0, 0], 10)) return true;
  if (hasPrefix(words, [0xff00, 0, 0, 0, 0, 0, 0, 0], 8)) return true;
  if (hasPrefix(words, [0x2001, 0x0db8, 0, 0, 0, 0, 0, 0], 32)) return true;
  if (hasPrefix(words, [0x2001, 0, 0, 0, 0, 0, 0, 0], 32)) return true;
  if (hasPrefix(words, [0x2002, 0, 0, 0, 0, 0, 0, 0], 16)) return true;

  return false;
}

export function isPublicIpAddress(address: string): boolean {
  const normalized = normalizeHostname(address);
  const version = isIP(normalized);

  if (version === 4) return !isDisallowedIpv4(normalized);
  if (version === 6) return !isDisallowedIpv6(normalized);
  return false;
}

function isDisallowedHostname(hostname: string): boolean {
  if (!hostname) return true;
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (hostname.endsWith('.local') || hostname.endsWith('.internal') || hostname.endsWith('.home')) {
    return true;
  }
  if (METADATA_HOSTNAMES.has(hostname)) return true;

  // Single-label names commonly resolve through local DNS search domains.
  if (!hostname.includes('.')) return true;

  const labels = hostname.split('.');
  return labels.some(
    (label) => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label),
  );
}

export function validateExternalHttpUrl(value: string): ExternalUrlValidationResult {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, code: 'INVALID_URL', reason: 'URL 无法解析' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, code: 'UNSUPPORTED_PROTOCOL', reason: '只允许 HTTP(S) URL' };
  }
  if (url.username || url.password) {
    return { ok: false, code: 'USERINFO_NOT_ALLOWED', reason: 'URL 不允许包含 userinfo' };
  }

  const expectedPort = url.protocol === 'http:' ? '80' : '443';
  if (url.port && url.port !== expectedPort) {
    return { ok: false, code: 'PORT_NOT_ALLOWED', reason: 'URL 只允许协议默认端口' };
  }

  const hostname = normalizeHostname(url.hostname);
  const ipVersion = isIP(hostname);
  if (ipVersion !== 0) {
    if (!isPublicIpAddress(hostname)) {
      return { ok: false, code: 'IP_ADDRESS_NOT_ALLOWED', reason: 'URL 指向非公网 IP' };
    }
    return { ok: true, url, hostname, requiresDnsResolution: false };
  }

  if (isDisallowedHostname(hostname)) {
    return { ok: false, code: 'HOSTNAME_NOT_ALLOWED', reason: 'URL 主机名不允许访问' };
  }

  return { ok: true, url, hostname, requiresDnsResolution: true };
}

export function validateResolvedExternalAddresses(
  hostname: string,
  addresses: readonly string[],
): ResolvedAddressValidationResult {
  const normalizedHostname = normalizeHostname(hostname);
  const uniqueAddresses = [...new Set(addresses.map(normalizeHostname))];

  if (uniqueAddresses.length === 0) {
    return { ok: false, code: 'NO_DNS_RESULTS', reason: `${normalizedHostname} 没有 DNS 解析结果` };
  }

  const rejected = uniqueAddresses.find((address) => !isPublicIpAddress(address));
  if (rejected) {
    return {
      ok: false,
      code: 'RESOLVED_ADDRESS_NOT_ALLOWED',
      reason: `${normalizedHostname} 解析到非公网地址 ${rejected}`,
    };
  }

  return { ok: true, addresses: uniqueAddresses };
}

/**
 * API/worker integration requirement:
 * 1. validateExternalHttpUrl before DNS lookup;
 * 2. resolve every A/AAAA record and call validateResolvedExternalAddresses;
 * 3. pin the approved address for the outbound connection;
 * 4. verify the socket's actual remoteAddress after connect and repeat all checks
 *    for every redirect. URL string validation alone does not stop DNS rebinding.
 */
export const SSRF_NETWORK_ENFORCEMENT_REQUIRED = true;
