import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import {
  createAgentCredential,
  createAgentCredentialMaterial,
  decryptAgentCredentialSecret,
  fingerprintAgentSecret,
} from '../../src/lib/agent/credential-store';

const originalVersion = process.env.AGENT_CREDENTIAL_KEY_VERSION;
const originalKeyV1 = process.env.AGENT_CREDENTIAL_MASTER_KEY_V1;
const originalKeyV2 = process.env.AGENT_CREDENTIAL_MASTER_KEY_V2;

function restoreEnvironment(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  restoreEnvironment('AGENT_CREDENTIAL_KEY_VERSION', originalVersion);
  restoreEnvironment('AGENT_CREDENTIAL_MASTER_KEY_V1', originalKeyV1);
  restoreEnvironment('AGENT_CREDENTIAL_MASTER_KEY_V2', originalKeyV2);
});

function configureKey(version = 1, byte = 7) {
  process.env.AGENT_CREDENTIAL_KEY_VERSION = String(version);
  process.env[`AGENT_CREDENTIAL_MASTER_KEY_V${version}`] = Buffer.alloc(32, byte).toString(
    'base64',
  );
}

test('creates high-entropy material and decrypts AES-256-GCM ciphertext', () => {
  configureKey();
  const material = createAgentCredentialMaterial();
  assert.match(material.keyId, /^agk_[A-Za-z0-9_-]{24}$/);
  assert.match(material.secret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(material.encryptionKeyVersion, 1);
  assert.equal(
    decryptAgentCredentialSecret(material.secretCiphertext, material.encryptionKeyVersion),
    material.secret,
  );
  assert.equal(material.secretFingerprint, fingerprintAgentSecret(material.secret));
  assert.ok(!material.secretCiphertext.includes(material.secret));
});

test('uses the record key version after current-key rotation', () => {
  configureKey(1, 11);
  const material = createAgentCredentialMaterial();
  configureKey(2, 22);
  assert.equal(decryptAgentCredentialSecret(material.secretCiphertext, 1), material.secret);
});

test('rejects tampered ciphertext and a wrong key', () => {
  configureKey(1, 31);
  const material = createAgentCredentialMaterial();
  process.env.AGENT_CREDENTIAL_MASTER_KEY_V2 = Buffer.alloc(32, 32).toString('base64');
  const parts = material.secretCiphertext.split('.');
  const payload = Buffer.from(parts[3], 'base64url');
  payload[0] ^= 1;
  parts[3] = payload.toString('base64url');
  assert.throws(
    () => decryptAgentCredentialSecret(parts.join('.'), 1),
    /ciphertext authentication failed/,
  );
  assert.throws(
    () => decryptAgentCredentialSecret(material.secretCiphertext, 2),
    /ciphertext authentication failed/,
  );
});

test('fingerprint is stable and does not expose the secret', () => {
  const secret = 'stable-test-secret';
  const fingerprint = fingerprintAgentSecret(secret);
  assert.equal(fingerprint, fingerprintAgentSecret(secret));
  assert.notEqual(fingerprint, fingerprintAgentSecret(`${secret}-changed`));
  assert.match(fingerprint, /^sha256:[A-Za-z0-9_-]{43}$/);
  assert.ok(!fingerprint.includes(secret));
});

test('fails closed for missing or malformed environment variables', () => {
  delete process.env.AGENT_CREDENTIAL_KEY_VERSION;
  delete process.env.AGENT_CREDENTIAL_MASTER_KEY_V1;
  assert.throws(() => createAgentCredentialMaterial(), /AGENT_CREDENTIAL_KEY_VERSION/);
  process.env.AGENT_CREDENTIAL_KEY_VERSION = '1';
  assert.throws(
    () => createAgentCredentialMaterial(),
    /AGENT_CREDENTIAL_MASTER_KEY_V1 is required/,
  );
  process.env.AGENT_CREDENTIAL_MASTER_KEY_V1 = 'not-base64';
  assert.throws(() => createAgentCredentialMaterial(), /must be valid base64/);
  process.env.AGENT_CREDENTIAL_MASTER_KEY_V1 = Buffer.alloc(31).toString('base64');
  assert.throws(() => createAgentCredentialMaterial(), /exactly 32 bytes/);
  process.env.AGENT_CREDENTIAL_KEY_VERSION = '0';
  assert.throws(() => createAgentCredentialMaterial(), /positive integer/);
});

test('rejects unknown scopes and unsafe rate limits before database access', async () => {
  await assert.rejects(
    createAgentCredential('admin-id', {
      name: 'Local worker',
      scopes: ['publish'],
      rateLimitPerMinute: 30,
    }),
    /scopes may only contain/,
  );
  await assert.rejects(
    createAgentCredential('admin-id', {
      name: 'Local worker',
      scopes: ['ingest'],
      rateLimitPerMinute: 601,
    }),
    /between 1 and 600/,
  );
});
