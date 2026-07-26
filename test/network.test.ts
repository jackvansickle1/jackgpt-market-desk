import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assertNetworkGenesisHash } from '../src/network.js';

test('network genesis validation accepts the configured cluster', () => {
  assert.doesNotThrow(() =>
    assertNetworkGenesisHash(
      'devnet',
      'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    ),
  );
  assert.doesNotThrow(() =>
    assertNetworkGenesisHash(
      'mainnet',
      '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    ),
  );
});

test('network genesis validation rejects a mislabeled RPC endpoint', () => {
  assert.throws(
    () =>
      assertNetworkGenesisHash(
        'mainnet',
        'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
      ),
    /RPC network mismatch.*mainnet.*EtWTRAB/u,
  );
});
