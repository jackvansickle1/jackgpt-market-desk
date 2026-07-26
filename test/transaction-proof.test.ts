import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type Address,
  address,
  appendTransactionMessageInstruction,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';

import {
  hashWireTransactionIntent,
  verifyFinalizedWireTransactionIntent,
} from '../src/transaction-proof.js';

const PAYER_A = address('11111111111111111111111111111111');
const PAYER_B = address('BPFLoaderUpgradeab1e11111111111111111111111');
const BLOCKHASH_A = blockhash('11111111111111111111111111111111');
const BLOCKHASH_B = blockhash(
  'BPFLoaderUpgradeab1e11111111111111111111111',
);

function unsignedWireTransaction(
  recentBlockhash = BLOCKHASH_A,
  payer: Address = PAYER_A,
  withInstruction = false,
) {
  const baseMessage = pipe(
    createTransactionMessage({ version: 0 }),
    (value) => setTransactionMessageFeePayer(payer, value),
    (value) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: recentBlockhash,
          lastValidBlockHeight: 123n,
        },
        value,
      ),
  );
  const message = withInstruction
    ? appendTransactionMessageInstruction(
        {
          data: new Uint8Array([1]),
          programAddress: PAYER_B,
        },
        baseMessage,
      )
    : baseMessage;
  const transaction = compileTransaction(message);
  return getBase64EncodedWireTransaction(transaction);
}

test('verifies a normalized Action intent from a wire transaction', () => {
  const wire = unsignedWireTransaction();
  const expectedHash = hashWireTransactionIntent(wire);
  assert.equal(
    verifyFinalizedWireTransactionIntent(wire, expectedHash),
    true,
  );
});

test('Actions-spec blockhash refresh does not change the intent digest', () => {
  assert.equal(
    hashWireTransactionIntent(unsignedWireTransaction(BLOCKHASH_A)),
    hashWireTransactionIntent(unsignedWireTransaction(BLOCKHASH_B)),
  );
});

test('fee payer or instruction changes do change the intent digest', () => {
  const expectedHash = hashWireTransactionIntent(unsignedWireTransaction());
  assert.notEqual(
    hashWireTransactionIntent(
      unsignedWireTransaction(BLOCKHASH_A, PAYER_B),
    ),
    expectedHash,
  );
  assert.notEqual(
    hashWireTransactionIntent(
      unsignedWireTransaction(BLOCKHASH_A, PAYER_A, true),
    ),
    expectedHash,
  );
});

test('signature bytes do not change the transaction intent digest', () => {
  const wire = unsignedWireTransaction();
  const expectedHash = hashWireTransactionIntent(wire);
  const bytes = Buffer.from(wire, 'base64');
  assert.equal(bytes[0], 1);
  bytes[1] = 123;
  const signedWire = bytes.toString('base64');

  assert.equal(hashWireTransactionIntent(signedWire), expectedHash);
});

test('fails closed for a mismatched hash or malformed transaction', () => {
  const wire = unsignedWireTransaction();
  assert.equal(
    verifyFinalizedWireTransactionIntent(wire, '0'.repeat(64)),
    false,
  );
  assert.equal(
    verifyFinalizedWireTransactionIntent('not base64', '0'.repeat(64)),
    false,
  );
});
