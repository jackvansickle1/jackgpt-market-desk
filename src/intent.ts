import {
  createHash,
  createHmac,
  timingSafeEqual,
} from 'node:crypto';

import { address } from '@solana/kit';

import type { SupportedNetwork } from './constants.js';
import type { CancellationMode } from './types.js';

const INTENT_FIELDS = [
  'action',
  'expiresAt',
  'messageHash',
  'network',
  'owner',
  'targetAllowance',
] as const;
const MAX_ENCODED_PAYLOAD_LENGTH = 5_462;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const TOKEN_SEGMENT = /^[A-Za-z0-9_-]+$/;

export interface CancellationIntent {
  action: CancellationMode;
  /**
   * Unix time in seconds. The token is invalid when this time is reached.
   */
  expiresAt: number;
  /**
   * Lowercase hexadecimal SHA-256 of the compiled transaction intent.
   * Signatures and the recent blockhash are intentionally excluded; every
   * semantic message byte remains bound.
   */
  messageHash: string;
  network: SupportedNetwork;
  owner: string;
  targetAllowance: string;
}

export type IntentSecret = string | Uint8Array;

function normalizeSecret(secret: IntentSecret): Buffer {
  const bytes =
    typeof secret === 'string'
      ? Buffer.from(secret, 'utf8')
      : Buffer.from(secret);
  if (bytes.length < 32) {
    throw new Error('Cancellation intent secret must contain at least 32 bytes');
  }
  return bytes;
}

function assertExactFields(value: Record<string, unknown>): void {
  const fields = Object.keys(value).sort();
  if (
    fields.length !== INTENT_FIELDS.length ||
    fields.some((field, index) => field !== INTENT_FIELDS[index])
  ) {
    throw new Error('Cancellation intent has an invalid schema');
  }
}

function assertAddress(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new Error(`Cancellation intent ${field} must be a Solana address`);
  }
  try {
    address(value);
  } catch {
    throw new Error(`Cancellation intent ${field} must be a Solana address`);
  }
}

function parseIntent(value: unknown): CancellationIntent {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    throw new Error('Cancellation intent must be an object');
  }

  const record = value as Record<string, unknown>;
  assertExactFields(record);
  assertAddress(record.owner, 'owner');
  assertAddress(record.targetAllowance, 'targetAllowance');

  if (
    record.action !== 'cancel-subscription' &&
    record.action !== 'revoke-now'
  ) {
    throw new Error('Cancellation intent action is invalid');
  }
  if (record.network !== 'devnet' && record.network !== 'mainnet') {
    throw new Error('Cancellation intent network is invalid');
  }
  if (
    typeof record.messageHash !== 'string' ||
    !SHA256_HEX.test(record.messageHash)
  ) {
    throw new Error('Cancellation intent messageHash is invalid');
  }
  if (
    typeof record.expiresAt !== 'number' ||
    !Number.isSafeInteger(record.expiresAt) ||
    record.expiresAt <= 0
  ) {
    throw new Error(
      'Cancellation intent expiresAt must be a positive Unix timestamp',
    );
  }

  return {
    action: record.action,
    expiresAt: record.expiresAt,
    messageHash: record.messageHash,
    network: record.network,
    owner: record.owner,
    targetAllowance: record.targetAllowance,
  };
}

function decodeBase64Url(segment: string): Buffer {
  if (
    segment.length === 0 ||
    !TOKEN_SEGMENT.test(segment) ||
    segment.length % 4 === 1
  ) {
    throw new Error('Invalid cancellation intent token');
  }
  const decoded = Buffer.from(segment, 'base64url');
  if (decoded.toString('base64url') !== segment) {
    throw new Error('Invalid cancellation intent token');
  }
  return decoded;
}

function intentMac(encodedPayload: string, secret: Buffer): Buffer {
  return createHmac('sha256', secret).update(encodedPayload, 'ascii').digest();
}

function equalMac(actual: Buffer, expected: Buffer): boolean {
  const comparable = Buffer.alloc(expected.length);
  actual.copy(comparable, 0, 0, expected.length);
  return (
    timingSafeEqual(comparable, expected) &&
    actual.length === expected.length
  );
}

export function hashTransactionMessageBytes(
  messageBytes: ArrayLike<number>,
): string {
  return createHash('sha256')
    .update(Uint8Array.from(messageBytes))
    .digest('hex');
}

/**
 * Creates a compact, URL-safe, authenticated cancellation intent.
 *
 * The payload is authenticated but not encrypted. Treat the token as opaque and
 * do not use its contents until `verifyIntentToken` succeeds.
 */
export function createIntentToken(
  intent: CancellationIntent,
  secret: IntentSecret,
): string {
  const checked = parseIntent(intent);
  const encodedPayload = Buffer.from(
    JSON.stringify(checked),
    'utf8',
  ).toString('base64url');
  const mac = intentMac(encodedPayload, normalizeSecret(secret));
  return `${encodedPayload}.${mac.toString('base64url')}`;
}

/**
 * Verifies the MAC, strict payload schema, and expiry, then returns the intent.
 */
export function verifyIntentToken(
  token: string,
  secret: IntentSecret,
  nowSeconds: number = Math.floor(Date.now() / 1_000),
): CancellationIntent {
  if (
    !Number.isSafeInteger(nowSeconds) ||
    nowSeconds < 0 ||
    typeof token !== 'string'
  ) {
    throw new Error('Invalid cancellation intent token');
  }

  const separator = token.indexOf('.');
  if (
    separator <= 0 ||
    separator !== token.lastIndexOf('.') ||
    separator > MAX_ENCODED_PAYLOAD_LENGTH
  ) {
    throw new Error('Invalid cancellation intent token');
  }

  const encodedPayload = token.slice(0, separator);
  const encodedMac = token.slice(separator + 1);
  if (!TOKEN_SEGMENT.test(encodedPayload) || encodedMac.length !== 43) {
    throw new Error('Invalid cancellation intent token');
  }
  const actualMac = decodeBase64Url(encodedMac);
  const expectedMac = intentMac(
    encodedPayload,
    normalizeSecret(secret),
  );
  if (!equalMac(actualMac, expectedMac)) {
    throw new Error('Invalid cancellation intent token');
  }

  const payloadBytes = decodeBase64Url(encodedPayload);
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadBytes.toString('utf8')) as unknown;
  } catch {
    throw new Error('Cancellation intent payload is not valid JSON');
  }
  const intent = parseIntent(parsed);
  if (intent.expiresAt <= nowSeconds) {
    throw new Error('Cancellation intent has expired');
  }
  return intent;
}
