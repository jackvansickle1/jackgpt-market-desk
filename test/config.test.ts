import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';

test('loadConfig uses safe local defaults', () => {
  const config = loadConfig({});
  assert.equal(config.host, '127.0.0.1');
  assert.ok(config.intentSecret.length >= 32);
  assert.equal(config.network, 'devnet');
  assert.equal(config.port, 8787);
  assert.equal(config.wallet, undefined);
});

test('loadConfig rejects unsupported networks', () => {
  assert.throws(
    () => loadConfig({ CANCELPROOF_NETWORK: 'testnet' }),
    /devnet.*mainnet/,
  );
});

test('loadConfig accepts only a complete decimal port', () => {
  assert.equal(loadConfig({ CANCELPROOF_PORT: '8791' }).port, 8791);

  for (const invalid of ['0', '8787junk', ' 8787', '8.5', '+8787', '65536']) {
    assert.throws(
      () => loadConfig({ CANCELPROOF_PORT: invalid }),
      /integer from 1 to 65535/,
    );
  }
});
