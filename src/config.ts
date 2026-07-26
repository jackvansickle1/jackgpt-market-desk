import {
  DEFAULT_HOST,
  DEFAULT_NETWORK,
  DEFAULT_PORT,
  DEFAULT_RPC_URL,
  type SupportedNetwork,
} from './constants.js';
import { randomBytes } from 'node:crypto';

export interface AppConfig {
  host: string;
  intentSecret: string;
  network: SupportedNetwork;
  port: number;
  rpcUrl: string;
  wallet?: string;
}

function parseNetwork(value: string | undefined): SupportedNetwork {
  const network = value ?? DEFAULT_NETWORK;
  if (network !== 'devnet' && network !== 'mainnet') {
    throw new Error('CANCELPROOF_NETWORK must be "devnet" or "mainnet"');
  }
  return network;
}

function parsePort(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT;
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error('CANCELPROOF_PORT must be an integer from 1 to 65535');
  }
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('CANCELPROOF_PORT must be an integer from 1 to 65535');
  }
  return port;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const wallet = env.CANCELPROOF_WALLET?.trim();
  const configuredSecret = env.CANCELPROOF_INTENT_SECRET?.trim();
  if (configuredSecret !== undefined && configuredSecret.length < 32) {
    throw new Error(
      'CANCELPROOF_INTENT_SECRET must contain at least 32 characters',
    );
  }
  return {
    host: env.CANCELPROOF_HOST?.trim() || DEFAULT_HOST,
    intentSecret: configuredSecret || randomBytes(32).toString('hex'),
    network: parseNetwork(env.CANCELPROOF_NETWORK),
    port: parsePort(env.CANCELPROOF_PORT),
    rpcUrl: env.SOLANA_RPC_URL?.trim() || DEFAULT_RPC_URL,
    ...(wallet ? { wallet } : {}),
  };
}
