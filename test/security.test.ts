import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  assertNoSecretMaterial,
  parsePublicAccountBody,
} from '../src/security.js';

test('accepts a public account field', () => {
  assert.equal(
    parsePublicAccountBody({ account: ' 11111111111111111111111111111111 ' }),
    '11111111111111111111111111111111',
  );
});

for (const key of ['privateKey', 'secret_key', 'seedPhrase', 'mnemonic']) {
  test(`rejects secret-bearing field ${key}`, () => {
    assert.throws(
      () => assertNoSecretMaterial({ account: 'public', [key]: 'do-not-use' }),
      /Refusing secret-bearing field/,
    );
  });
}
