import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { address, createSolanaRpc } from '@solana/kit';
import {
  SUBSCRIPTIONS_PROGRAM_ADDRESS,
  decodeDelegationAccount,
  getRecurringDelegationDecoder,
  type Delegation,
  type RawProgramAccount,
} from '@solana/subscriptions';
import { fetchSysvarClock } from '@solana/sysvars';

import { scanWallet, prepareCancellation } from '../src/solana.js';
import { assertRpcNetwork } from '../src/network.js';

type EvidenceNetwork = 'devnet' | 'mainnet';

const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PROGRAM_ADDRESS = address(SUBSCRIPTIONS_PROGRAM_ADDRESS);
const DEFAULT_MIN_OWNER_LAMPORTS = 100_000n;
const DEFAULT_MAX_CANDIDATES = 200;
const RPC_TIMEOUT_MS = 30_000;

interface SearchCounters {
  decodedRecurring: number;
  decodeRejected: number;
  eligibleByTime: number;
  enoughOwnerSol: number;
  ownerScans: number;
  prepareAttempts: number;
  programAccounts: number;
}

interface PublicEvidence {
  evidenceVersion: 1;
  generatedAt: string;
  network: EvidenceNetwork;
  program: string;
  readOnly: true;
  source: {
    observedSlot: string;
    clusterUnixTimestamp: string;
    genesisHashVerified: true;
    programExecutable: true;
    rpcEndpoint: 'omitted';
    selection: string;
  };
  search: SearchCounters & {
    minimumOwnerLamports: string;
  };
  candidate: {
    wallet: string;
    target: string;
    mint: string;
    delegatee: string;
    amountPerPeriodBaseUnits: string;
    amountPulledInPeriodBaseUnits: string;
    currentPeriodStartTs: string;
    periodLengthSeconds: string;
    expiryTs: string;
    ownerBalanceLamports: string;
  };
  cancelProof: {
    authorityStatus: 'valid';
    maxPotentialPullAmountBaseUnits: string;
    pullBlockers: [];
    pullRisk: 'no-known-blocker';
    scanCount: number;
    scanFoundTarget: true;
    preparedAction: 'revoke-now';
    tokenAccountStatus: 'ready';
    transactionIntentHashSha256: string;
    simulation: {
      ok: true;
      error: null;
      unitsConsumed: string | null;
      logCount: number;
    };
  };
  explorer: {
    program: string;
    target: string;
    wallet: string;
  };
  safety: {
    privateKeyLoaded: false;
    transactionSigned: false;
    transactionSent: false;
    onChainStateChanged: false;
    unsignedTransactionOmittedFromEvidence: true;
  };
}

function parseNetwork(value: string | undefined): EvidenceNetwork {
  const network = value?.trim() || 'devnet';
  if (network !== 'devnet' && network !== 'mainnet') {
    throw new Error(
      'CANCELPROOF_EVIDENCE_NETWORK must be "devnet" or "mainnet"',
    );
  }
  return network;
}

function parsePositiveInteger(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined || value.trim() === '') return fallback;
  if (!/^[1-9][0-9]*$/u.test(value)) {
    throw new Error(`${name} must be a positive integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${name} exceeds the safe integer range`);
  }
  return parsed;
}

function parseLamports(value: string | undefined): bigint {
  if (value === undefined || value.trim() === '') {
    return DEFAULT_MIN_OWNER_LAMPORTS;
  }
  if (!/^[1-9][0-9]*$/u.test(value)) {
    throw new Error(
      'CANCELPROOF_EVIDENCE_MIN_OWNER_LAMPORTS must be a positive integer',
    );
  }
  return BigInt(value);
}

function defaultRpcUrl(network: EvidenceNetwork): string {
  return network === 'mainnet'
    ? 'https://api.mainnet-beta.solana.com'
    : 'https://api.devnet.solana.com';
}

function explorerAddressUrl(
  value: string,
  network: EvidenceNetwork,
): string {
  const cluster = network === 'mainnet' ? '' : '?cluster=devnet';
  return `https://explorer.solana.com/address/${value}${cluster}`;
}

function isTimeEligible(
  candidate: Extract<Delegation, { kind: 'recurring' }>,
  nowSeconds: bigint,
): boolean {
  const { currentPeriodStartTs, expiryTs } = candidate.data;
  return (
    currentPeriodStartTs <= nowSeconds &&
    (expiryTs === 0n || expiryTs > nowSeconds)
  );
}

function compareCandidates(
  left: Extract<Delegation, { kind: 'recurring' }>,
  right: Extract<Delegation, { kind: 'recurring' }>,
): number {
  const leftExpiry = left.data.expiryTs;
  const rightExpiry = right.data.expiryTs;
  if (leftExpiry === rightExpiry) {
    return String(left.address).localeCompare(String(right.address));
  }
  if (leftExpiry === 0n) return 1;
  if (rightExpiry === 0n) return -1;
  return leftExpiry < rightExpiry ? -1 : 1;
}

function safelyDecodeRecurring(
  rawAccounts: readonly RawProgramAccount[],
  counters: SearchCounters,
): Array<Extract<Delegation, { kind: 'recurring' }>> {
  const recurring: Array<Extract<Delegation, { kind: 'recurring' }>> = [];
  for (const raw of rawAccounts) {
    try {
      const decoded = decodeDelegationAccount(raw, PROGRAM_ADDRESS);
      if (
        decoded?.kind === 'recurring' &&
        decoded.data.amountPerPeriod > 0n &&
        decoded.data.periodLengthS > 0n
      ) {
        recurring.push(decoded);
        counters.decodedRecurring += 1;
      } else {
        counters.decodeRejected += 1;
      }
    } catch {
      counters.decodeRejected += 1;
    }
  }
  return recurring;
}

async function collectEvidence(): Promise<{
  evidence: PublicEvidence;
  outputPath: string;
}> {
  const network = parseNetwork(
    process.env.CANCELPROOF_EVIDENCE_NETWORK,
  );
  const rpcUrl =
    process.env.CANCELPROOF_EVIDENCE_RPC_URL?.trim() ||
    defaultRpcUrl(network);
  const minimumOwnerLamports = parseLamports(
    process.env.CANCELPROOF_EVIDENCE_MIN_OWNER_LAMPORTS,
  );
  const maxCandidates = parsePositiveInteger(
    process.env.CANCELPROOF_EVIDENCE_MAX_CANDIDATES,
    DEFAULT_MAX_CANDIDATES,
    'CANCELPROOF_EVIDENCE_MAX_CANDIDATES',
  );
  const outputPath =
    process.env.CANCELPROOF_EVIDENCE_OUT?.trim() ||
    join(
      PROJECT_ROOT,
      'docs',
      'evidence',
      `live-readonly-${network}.json`,
    );
  const rpc = createSolanaRpc(rpcUrl);
  await assertRpcNetwork(rpc, network);
  const clock = await fetchSysvarClock(rpc, {
    commitment: 'confirmed',
  });
  const counters: SearchCounters = {
    decodedRecurring: 0,
    decodeRejected: 0,
    eligibleByTime: 0,
    enoughOwnerSol: 0,
    ownerScans: 0,
    prepareAttempts: 0,
    programAccounts: 0,
  };

  const programAccount = await rpc
      .getAccountInfo(PROGRAM_ADDRESS, {
        commitment: 'confirmed',
        dataSlice: { length: 0, offset: 0 },
        encoding: 'base64',
        minContextSlot: clock.slot,
      })
      .send({ abortSignal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
  if (programAccount.value?.executable !== true) {
    throw new Error(
      'The canonical Solana Subscriptions program is not executable on the selected network',
    );
  }

  const recurringAccountSize = getRecurringDelegationDecoder().fixedSize;
  const rawAccounts = await rpc
    .getProgramAccounts(PROGRAM_ADDRESS, {
      commitment: 'confirmed',
      encoding: 'base64',
      filters: [{ dataSize: BigInt(recurringAccountSize) }],
      minContextSlot: clock.slot,
    })
    .send({ abortSignal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
  counters.programAccounts = rawAccounts.length;

  const nowSeconds = BigInt(clock.unixTimestamp);
  const candidates = safelyDecodeRecurring(rawAccounts, counters)
    .filter((candidate) => isTimeEligible(candidate, nowSeconds))
    .sort(compareCandidates);
  counters.eligibleByTime = candidates.length;

  const ownerBalances = new Map<string, bigint>();
  for (const candidate of candidates.slice(0, maxCandidates)) {
    const owner = String(candidate.data.header.delegator);
    let ownerBalance = ownerBalances.get(owner);
    if (ownerBalance === undefined) {
      const balanceResponse = await rpc
        .getBalance(address(owner), { commitment: 'confirmed' })
        .send({ abortSignal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
      ownerBalance = balanceResponse.value;
      ownerBalances.set(owner, ownerBalance);
    }
    if (ownerBalance < minimumOwnerLamports) continue;
    counters.enoughOwnerSol += 1;

    try {
      counters.ownerScans += 1;
      const scan = await scanWallet(rpcUrl, owner, network);
      const scanned = scan.allowances.find(
        (allowance) =>
          allowance.kind === 'recurring' &&
          allowance.address === String(candidate.address),
      );
      if (!scanned) continue;
      if (
        scanned.authorityStatus !== 'valid' ||
        scanned.pullRisk !== 'no-known-blocker' ||
        scanned.tokenAccountStatus !== 'ready' ||
        scanned.maxPotentialPullAmount === null ||
        scanned.pullBlockers.length !== 0
      ) {
        continue;
      }

      counters.prepareAttempts += 1;
      const prepared = await prepareCancellation(
        rpcUrl,
        owner,
        String(candidate.address),
        network,
      );
      if (
        prepared.action !== 'revoke-now' ||
        prepared.simulation.error !== null
      ) {
        continue;
      }

      const evidence: PublicEvidence = {
        evidenceVersion: 1,
        generatedAt: new Date().toISOString(),
        network,
        program: SUBSCRIPTIONS_PROGRAM_ADDRESS,
        readOnly: true,
        source: {
          observedSlot: String(clock.slot),
          clusterUnixTimestamp: String(clock.unixTimestamp),
          genesisHashVerified: true,
          programExecutable: true,
          rpcEndpoint: 'omitted',
          selection:
            'First deterministic, safely decoded, started and unexpired recurring delegation whose owner met the SOL threshold and whose CancelProof scan and unsigned cancellation simulation succeeded.',
        },
        search: {
          ...counters,
          minimumOwnerLamports: String(minimumOwnerLamports),
        },
        candidate: {
          wallet: owner,
          target: String(candidate.address),
          mint: String(candidate.data.mint),
          delegatee: String(candidate.data.header.delegatee),
          amountPerPeriodBaseUnits: String(
            candidate.data.amountPerPeriod,
          ),
          amountPulledInPeriodBaseUnits: String(
            candidate.data.amountPulledInPeriod,
          ),
          currentPeriodStartTs: String(
            candidate.data.currentPeriodStartTs,
          ),
          periodLengthSeconds: String(candidate.data.periodLengthS),
          expiryTs: String(candidate.data.expiryTs),
          ownerBalanceLamports: String(ownerBalance),
        },
        cancelProof: {
          authorityStatus: 'valid',
          maxPotentialPullAmountBaseUnits:
            scanned.maxPotentialPullAmount,
          pullBlockers: [],
          pullRisk: 'no-known-blocker',
          scanCount: scan.count,
          scanFoundTarget: true,
          preparedAction: 'revoke-now',
          tokenAccountStatus: 'ready',
          transactionIntentHashSha256:
            prepared.transactionIntentHash,
          simulation: {
            ok: true,
            error: null,
            unitsConsumed: prepared.simulation.unitsConsumed,
            logCount: prepared.simulation.logs.length,
          },
        },
        explorer: {
          program: explorerAddressUrl(
            SUBSCRIPTIONS_PROGRAM_ADDRESS,
            network,
          ),
          target: explorerAddressUrl(String(candidate.address), network),
          wallet: explorerAddressUrl(owner, network),
        },
        safety: {
          privateKeyLoaded: false,
          transactionSigned: false,
          transactionSent: false,
          onChainStateChanged: false,
          unsignedTransactionOmittedFromEvidence: true,
        },
      };
      return { evidence, outputPath };
    } catch {
      // The account may have changed between enumeration and simulation.
      // Continue without exposing RPC details or candidate-specific errors.
    }
  }

  throw new Error(
    `No eligible recurring delegation produced a successful read-only simulation. Queried ${counters.programAccounts} program accounts, decoded ${counters.decodedRecurring}, and found ${counters.eligibleByTime} time-eligible candidates.`,
  );
}

async function main(): Promise<void> {
  const { evidence, outputPath } = await collectEvidence();
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(
    outputPath,
    `${JSON.stringify(evidence, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o644 },
  );
  process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  process.stderr.write(
    'Read-only evidence complete: no key loaded, transaction signed, transaction sent, or on-chain state changed.\n',
  );
}

function sanitizedErrorMessage(error: unknown): string {
  let message = error instanceof Error ? error.message : String(error);
  const configuredRpc =
    process.env.CANCELPROOF_EVIDENCE_RPC_URL?.trim();
  if (configuredRpc) {
    message = message.replaceAll(configuredRpc, '<RPC_ENDPOINT>');
  }
  return message.replace(/https?:\/\/[^\s"'<>]+/gu, '<RPC_ENDPOINT>');
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Read-only evidence failed: ${sanitizedErrorMessage(error)}\n`,
  );
  process.exitCode = 1;
});
