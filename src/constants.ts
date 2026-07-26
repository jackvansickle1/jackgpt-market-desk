export const SUBSCRIPTIONS_PROGRAM_ADDRESS =
  'De1egAFMkMWZSN5rYXRj9CAdheBamobVNubTsi9avR44' as const;

export const DEFAULT_RPC_URL = 'https://api.devnet.solana.com';
export const DEFAULT_NETWORK = 'devnet';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8787;

export const NETWORK_GENESIS_HASHES = {
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
  mainnet: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
} as const;

export const NETWORK_CHAIN_IDS = {
  // CAIP-2 Solana references use the first 32 characters of the genesis hash.
  devnet: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
  mainnet: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
} as const;

export type SupportedNetwork = keyof typeof NETWORK_CHAIN_IDS;
