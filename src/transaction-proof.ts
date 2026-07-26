import { timingSafeEqual } from 'node:crypto';

import {
  getTransactionDecoder,
  type Base64EncodedWireTransaction,
} from '@solana/kit';

import { hashTransactionMessageBytes } from './intent.js';

const SHA256_HEX = /^[0-9a-f]{64}$/;
const MAX_WIRE_TRANSACTION_LENGTH = 16 * 1024;

function decodeBase64WireTransaction(
  wireTransaction: string,
): Uint8Array {
  if (
    wireTransaction.length === 0 ||
    wireTransaction.length > MAX_WIRE_TRANSACTION_LENGTH ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(wireTransaction)
  ) {
    throw new Error('Wire transaction must be canonical base64');
  }

  const unpadded = wireTransaction.replace(/=+$/, '');
  if (
    unpadded.length % 4 === 1 ||
    unpadded.includes('=') ||
    wireTransaction.length - unpadded.length > 2
  ) {
    throw new Error('Wire transaction must be canonical base64');
  }

  const bytes = Buffer.from(wireTransaction, 'base64');
  if (bytes.toString('base64').replace(/=+$/, '') !== unpadded) {
    throw new Error('Wire transaction must be canonical base64');
  }
  return bytes;
}

function decodeShortU16(
  bytes: ArrayLike<number>,
  start: number,
): { next: number; value: number } {
  let value = 0;
  let shift = 0;
  for (let index = 0; index < 3; index += 1) {
    const byte = bytes[start + index];
    if (byte === undefined) {
      throw new Error('Compiled transaction message is truncated');
    }
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { next: start + index + 1, value };
    }
    shift += 7;
  }
  throw new Error('Compiled transaction message has an invalid short vector');
}

/**
 * Zeroes only the recent-blockhash bytes in a compiled legacy/v0 message.
 *
 * Solana Actions clients are required to replace an unsigned response's
 * recent blockhash before signing. Every other byte—including fee payer,
 * account order, instruction data, and lookup tables—remains authenticated.
 */
function normalizeMessageForActionIntent(
  messageBytes: ArrayLike<number>,
): Uint8Array {
  if (messageBytes.length < 4) {
    throw new Error('Compiled transaction message is truncated');
  }

  let offset = 0;
  const first = messageBytes[0]!;
  if ((first & 0x80) !== 0) {
    const version = first & 0x7f;
    if (version !== 0) {
      throw new Error(`Unsupported transaction message version ${version}`);
    }
    offset += 1;
  }

  offset += 3; // Message header.
  const accountCount = decodeShortU16(messageBytes, offset);
  if (accountCount.value < 1) {
    throw new Error('Compiled transaction message has no fee payer');
  }
  const recentBlockhashOffset =
    accountCount.next + accountCount.value * 32;
  if (recentBlockhashOffset + 32 > messageBytes.length) {
    throw new Error('Compiled transaction message is truncated');
  }

  const normalized = Uint8Array.from(messageBytes);
  normalized.fill(0, recentBlockhashOffset, recentBlockhashOffset + 32);
  return normalized;
}

/**
 * Authenticates a wallet-signable Action intent while permitting the
 * Actions-spec-mandated recent-blockhash refresh.
 */
export function hashWireTransactionIntent(
  wireTransaction: Base64EncodedWireTransaction | string,
): string {
  const bytes = decodeBase64WireTransaction(String(wireTransaction));
  const transaction = getTransactionDecoder().decode(bytes);
  return hashTransactionMessageBytes(
    normalizeMessageForActionIntent(transaction.messageBytes),
  );
}

/**
 * Compares an expected normalized Action-intent digest with a finalized wire
 * transaction. The caller must separately enforce finality and success.
 */
export function verifyFinalizedWireTransactionIntent(
  finalizedWireTransaction: Base64EncodedWireTransaction | string,
  expectedMessageHash: string,
): boolean {
  if (!SHA256_HEX.test(expectedMessageHash)) return false;

  try {
    const actual = Buffer.from(
      hashWireTransactionIntent(finalizedWireTransaction),
      'hex',
    );
    const expected = Buffer.from(expectedMessageHash, 'hex');
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
