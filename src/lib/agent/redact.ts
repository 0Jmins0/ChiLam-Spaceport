const SENSITIVE_KEY = /(authorization|cookie|password|secret|signature|token|ciphertext)/i;
const SENSITIVE_QUERY_KEY = /^(access_token|api_key|apikey|key|signature|sig|token)$/i;

function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEY.test(key)) url.searchParams.set(key, '[REDACTED]');
    }
    return url.toString();
  } catch {
    return value;
  }
}

export function redactAgentLogValue(value: unknown, key = ''): unknown {
  if (SENSITIVE_KEY.test(key)) return '[REDACTED]';
  if (typeof value === 'string') return /^https?:\/\//i.test(value) ? redactUrl(value) : value;
  if (Array.isArray(value)) return value.map((item) => redactAgentLogValue(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([childKey, childValue]) => [
        childKey,
        redactAgentLogValue(childValue, childKey),
      ]),
    );
  }
  return value;
}
