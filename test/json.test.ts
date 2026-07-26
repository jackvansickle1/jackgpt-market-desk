import assert from 'node:assert/strict';
import { test } from 'node:test';

import { jsonSafe, stringifyJson } from '../src/json.js';

test('jsonSafe recursively converts bigint values', () => {
  assert.deepEqual(jsonSafe({ amount: 5n, nested: [1n] }), {
    amount: '5',
    nested: ['1'],
  });
  assert.equal(stringifyJson({ amount: 5n }), '{"amount":"5"}');
});
