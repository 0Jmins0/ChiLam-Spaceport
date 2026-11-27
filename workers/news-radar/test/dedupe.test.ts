import assert from 'node:assert/strict';
import test from 'node:test';

import { fingerprintUrl, normalizeUrl, sha256 } from '#src/dedupe';

test('normalizes URLs without tracking parameters or fragments', () => {
  const normalized = normalizeUrl(
    'HTTPS://Example.COM:443/news//item/?utm_source=x&b=2&a=1#section',
  );
  assert.equal(normalized, 'https://example.com/news/item?a=1&b=2');
  assert.equal(fingerprintUrl(normalized), fingerprintUrl(`${normalized}#ignored`));
});

test('computes stable SHA-256 hashes', () => {
  assert.equal(
    sha256('chilam'),
    'fa3b6cb708060ca062b7c5161d82c20c274cdc8e6a9619e9fa970ed0d56afba0',
  );
});
