import { createSolanaRpc } from '@solana/kit';

import {
  NETWORK_GENESIS_HASHES,
  type SupportedNetwork,
} from './constants.js';

type SolanaRpc = ReturnType<typeof createSolanaRpc>;

export function assertNetworkGenesisHash(
  network: SupportedNetwork,
  actualGenesisHash: string,
): void {
  const expectedGenesisHash = NETWORK_GENESIS_HASHES[network];
  if (actualGenesisHash !== expectedGenesisHash) {
    throw new Error(
      `RPC network mismatch: configured ${network}, expected genesis hash ${expectedGenesisHash}, received ${actualGenesisHash}`,
    );
  }
}

/**
 * Bind every transaction-sensitive operation to the configured cluster.
 * The Actions response advertises this same genesis hash in
 * X-Blockchain-Ids.
 */
export async function assertRpcNetwork(
  rpc: SolanaRpc,
  network: SupportedNetwork,
): Promise<void> {
  const actualGenesisHash = String(await rpc.getGenesisHash().send());
  assertNetworkGenesisHash(network, actualGenesisHash);
}
