#!/usr/bin/env node

import { loadConfig } from './config.js';
import type { SupportedNetwork } from './constants.js';
import { stringifyJson } from './json.js';
import {
  getCancellationReceipt,
  prepareCancellation,
  scanWallet,
} from './solana.js';

type ParsedArgs = Record<string, string | boolean>;

function parseArgs(argv: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token?.startsWith('--')) continue;
    const name = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      parsed[name] = true;
    } else {
      parsed[name] = next;
      index += 1;
    }
  }
  return parsed;
}

function required(args: ParsedArgs, name: string, fallback?: string): string {
  const value = args[name] ?? fallback;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Missing required --${name}`);
  }
  return value.trim();
}

function optionalInteger(
  args: ParsedArgs,
  name: string,
): number | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    throw new Error(`--${name} must be a non-negative integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`--${name} exceeds the safe integer range`);
  }
  return parsed;
}

function usage(): string {
  return [
    'CancelProof — non-custodial Solana subscription guardian',
    '',
    'Commands:',
    '  scan --wallet <address> [--limit 1-20] [--offset <n>] [--rpc-url <url>] [--network devnet|mainnet]',
    '  prepare --wallet <address> --allowance <address> [--rpc-url <url>]',
    '  receipt --wallet <address> --allowance <address> --signature <signature> --action <cancel-subscription|revoke-now> --message-hash <sha256>',
    '  serve',
    '',
    'CancelProof never accepts a private key and never sends a transaction.',
  ].join('\n');
}

function supportedNetwork(value: string): SupportedNetwork {
  if (value !== 'devnet' && value !== 'mainnet') {
    throw new Error('--network must be "devnet" or "mainnet"');
  }
  return value;
}

async function main(): Promise<void> {
  const [command = 'help', ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const config = loadConfig();
  const rpcUrl = required(args, 'rpc-url', config.rpcUrl);
  const network = supportedNetwork(
    required(args, 'network', config.network),
  );

  if (command === 'scan') {
    const wallet = required(args, 'wallet', config.wallet);
    const limit = optionalInteger(args, 'limit');
    const offset = optionalInteger(args, 'offset');
    console.log(
      stringifyJson(
        await scanWallet(rpcUrl, wallet, network, {
          ...(limit === undefined ? {} : { limit }),
          ...(offset === undefined ? {} : { offset }),
        }),
        true,
      ),
    );
    return;
  }

  if (command === 'prepare') {
    const wallet = required(args, 'wallet', config.wallet);
    const allowance = required(args, 'allowance');
    console.log(
      stringifyJson(
        await prepareCancellation(rpcUrl, wallet, allowance, network),
        true,
      ),
    );
    return;
  }

  if (command === 'receipt') {
    const wallet = required(args, 'wallet', config.wallet);
    const allowance = required(args, 'allowance');
    const transactionSignature = required(args, 'signature');
    const action = required(args, 'action');
    if (action !== 'revoke-now' && action !== 'cancel-subscription') {
      throw new Error(
        '--action must be "revoke-now" or "cancel-subscription"',
      );
    }
    const messageHash = required(args, 'message-hash');
    console.log(
      stringifyJson(
        await getCancellationReceipt(
          rpcUrl,
          wallet,
          allowance,
          transactionSignature,
          network,
          action,
          messageHash,
        ),
        true,
      ),
    );
    return;
  }

  if (command === 'serve') {
    await import('./server.js');
    return;
  }

  console.log(usage());
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(stringifyJson({ error: message }, true));
  process.exitCode = 1;
});
