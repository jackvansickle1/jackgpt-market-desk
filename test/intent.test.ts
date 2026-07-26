import assert from 'node:assert/strict';
import {
  createHmac,
  randomBytes,
} from 'node:crypto';
import { test } from 'node:test';

import {
  createIntentToken,
  hashTransactionMessageBytes,
  verifyIntentToken,
  type CancellationIntent,
} from '../src/intent.js';

const OWNER = '11111111111111111111111111111111';
const ALLOWANCE = 'De1egAFMkMWZSN5rYXRj9CAdheBamobVNubTsi9avR44';
const SECRET = randomBytes(32);
const NOW = 1_800_000_000;

function intent(
  overrides: Partial<CancellationIntent> = {},
): CancellationIntent {
  return {
    action: 'revoke-now',
    expiresAt: NOW + 300,
    messageHash: hashTransactionMessageBytes(
      new Uint8Array([1, 2, 3, 4]),
    ),
    network: 'devnet',
    owner: OWNER,
    targetAllowance: ALLOWANCE,
    ...overrides,
  };
}

test('creates and verifies a URL-safe authenticated intent', () => {
  const expected = intent();
  const token = createIntentToken(expected, SECRET);

  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(verifyIntentToken(token, SECRET, NOW), expected);
});

test('rejects payload and MAC tampering', () => {
  const token = createIntentToken(intent(), SECRET);
  const [payload, mac] = token.split('.');
  assert.ok(payload);
  assert.ok(mac);

  const changedPayload =
    `${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}`;
  assert.throws(
    () => verifyIntentToken(`${changedPayload}.${mac}`, SECRET, NOW),
    /Invalid cancellation intent token/,
  );
  const changedMac = `${mac.slice(0, -1)}${mac.endsWith('A') ? 'B' : 'A'}`;
  assert.throws(
    () => verifyIntentToken(`${payload}.${changedMac}`, SECRET, NOW),
    /Invalid cancellation intent token/,
  );
  assert.throws(
    () => verifyIntentToken(token, randomBytes(32), NOW),
    /Invalid cancellation intent token/,
  );
});

test('rejects an intent at its exact expiry boundary', () => {
  const token = createIntentToken(intent({ expiresAt: NOW }), SECRET);
  assert.throws(
    () => verifyIntentToken(token, SECRET, NOW),
    /expired/,
  );
});

test('enforces an exact authenticated schema', () => {
  const payload = {
    ...intent(),
    redirect: 'https://attacker.invalid',
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString(
    'base64url',
  );
  const mac = createHmac('sha256', SECRET)
    .update(encodedPayload, 'ascii')
    .digest('base64url');

  assert.throws(
    () => verifyIntentToken(`${encodedPayload}.${mac}`, SECRET, NOW),
    /invalid schema/,
  );
});

test('requires valid addresses, hash, network, action, and a strong secret', () => {
  assert.throws(
    () => createIntentToken(intent({ owner: 'not-an-address' }), SECRET),
    /owner must be a Solana address/,
  );
  assert.throws(
    () => createIntentToken(intent({ messageHash: 'abc' }), SECRET),
    /messageHash/,
  );
  assert.throws(
    () =>
      createIntentToken(
        intent({ network: 'testnet' as CancellationIntent['network'] }),
        SECRET,
      ),
    /network/,
  );
  assert.throws(
    () =>
      createIntentToken(
        intent({ action: 'transfer' as CancellationIntent['action'] }),
        SECRET,
      ),
    /action/,
  );
  assert.throws(
    () => createIntentToken(intent(), 'too-short'),
    /at least 32 bytes/,
  );
});
