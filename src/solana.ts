import type {
  Address,
  Base64EncodedWireTransaction,
  Instruction,
  Signature,
} from '@solana/kit';
import {
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signature,
} from '@solana/kit';
import {
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import {
  CURRENT_PROGRAM_VERSION,
  type Delegation,
  type Plan,
  type SubscriptionAuthority,
  fetchAllMaybePlan,
  fetchAllMaybeSubscriptionAuthority,
  fetchDelegationsByDelegator,
  fetchMaybePlan,
  fetchMaybeSubscriptionDelegation,
  findSubscriptionAuthorityPda,
  getCancelSubscriptionOverlayInstructionAsync,
  getRevokeDelegationOverlayInstruction,
  getRevokeSubscriptionOverlayInstruction,
} from '@solana/subscriptions';
import { fetchSysvarClock } from '@solana/sysvars';

import { SUBSCRIPTIONS_PROGRAM_ADDRESS } from './constants.js';
import type { SupportedNetwork } from './constants.js';
import { assertRpcNetwork } from './network.js';
import type {
  AllowanceState,
  AllowanceSummary,
  AuthorityStatus,
  CancellationReceipt,
  PreparedCancellation,
  PullBlocker,
  TokenAccountStatus,
  WalletScan,
} from './types.js';
import type { CancellationMode } from './types.js';
import {
  hashWireTransactionIntent,
  verifyFinalizedWireTransactionIntent,
} from './transaction-proof.js';

type SolanaRpc = ReturnType<typeof createSolanaRpc>;
type ContextSlot = Awaited<
  ReturnType<typeof fetchSysvarClock>
>['slot'];
const DEFAULT_SCAN_LIMIT = 5;
const MAX_SCAN_LIMIT = 20;
const TOKEN_2022_PROGRAM_ADDRESS = address(
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
);
const MULTIPLE_ACCOUNTS_BATCH_SIZE = 100;

export interface PullPrerequisites {
  authorityStatus: AuthorityStatus;
  blockers: PullBlocker[];
  delegatedAmount: bigint | null;
  tokenAccountStatus: TokenAccountStatus;
  tokenBalance: bigint | null;
}

export interface ScanWalletOptions {
  limit?: number;
  nowSeconds?: bigint;
  offset?: number;
}

function asString(value: bigint | number | string): string {
  return String(value);
}

function cleanMetadataUri(value: string): string | null {
  const cleaned = value.replace(/\0+$/u, '').trim();
  return cleaned || null;
}

function isExpired(expiryTs: bigint, nowSeconds: bigint): boolean {
  return expiryTs !== 0n && nowSeconds > expiryTs;
}

function remaining(amount: bigint, spent: bigint): bigint {
  return spent >= amount ? 0n : amount - spent;
}

/**
 * Mirrors the deployed program's recurring-period advancement rules and
 * returns the positive amount that can be pulled at `nowSeconds`.
 */
function recurringAvailableNow(
  amountPerPeriod: bigint,
  amountPulledInPeriod: bigint,
  currentPeriodStartTs: bigint,
  periodLengthS: bigint,
  expiryTs: bigint,
  nowSeconds: bigint,
): bigint {
  if (
    amountPerPeriod <= 0n ||
    periodLengthS <= 0n ||
    nowSeconds < currentPeriodStartTs ||
    isExpired(expiryTs, nowSeconds)
  ) {
    return 0n;
  }

  const elapsed = nowSeconds - currentPeriodStartTs;
  if (elapsed < periodLengthS) {
    return remaining(amountPerPeriod, amountPulledInPeriod);
  }

  const candidateStart =
    currentPeriodStartTs + (elapsed / periodLengthS) * periodLengthS;
  if (expiryTs === 0n || candidateStart < expiryTs) {
    return amountPerPeriod;
  }

  const lastBillable = expiryTs - 1n;
  if (lastBillable < currentPeriodStartTs) {
    return remaining(amountPerPeriod, amountPulledInPeriod);
  }
  const lastInBoundsStart =
    currentPeriodStartTs +
    ((lastBillable - currentPeriodStartTs) / periodLengthS) *
      periodLengthS;
  return lastInBoundsStart > currentPeriodStartTs
    ? amountPerPeriod
    : remaining(amountPerPeriod, amountPulledInPeriod);
}

function planTermsMatch(
  delegation: Extract<Delegation, { kind: 'subscription' }>,
  plan: Plan,
): boolean {
  return (
    delegation.data.terms.amount === plan.data.terms.amount &&
    delegation.data.terms.periodHours === plan.data.terms.periodHours &&
    delegation.data.terms.createdAt === plan.data.terms.createdAt
  );
}

function classifyDelegation(
  delegation: Delegation,
  plan: Plan | undefined,
  nowSeconds: bigint,
): {
  availableAmount: bigint;
  nextAction: CancellationMode | null;
  state: AllowanceState;
} {
  if (delegation.data.header.version !== CURRENT_PROGRAM_VERSION) {
    const canRevoke =
      delegation.kind !== 'subscription' ||
      (delegation.data.expiresAtTs !== 0n &&
        nowSeconds >= delegation.data.expiresAtTs);
    return {
      availableAmount: 0n,
      nextAction: canRevoke ? 'revoke-now' : null,
      state: 'unsupported-version',
    };
  }
  if (delegation.kind === 'fixed') {
    if (isExpired(delegation.data.expiryTs, nowSeconds)) {
      return {
        availableAmount: 0n,
        nextAction: 'revoke-now',
        state: 'expired',
      };
    }
    if (delegation.data.amount === 0n) {
      return {
        availableAmount: 0n,
        nextAction: 'revoke-now',
        state: 'exhausted',
      };
    }
    return {
      availableAmount: delegation.data.amount,
      nextAction: 'revoke-now',
      state: 'active',
    };
  }

  if (delegation.kind === 'recurring') {
    if (isExpired(delegation.data.expiryTs, nowSeconds)) {
      return {
        availableAmount: 0n,
        nextAction: 'revoke-now',
        state: 'expired',
      };
    }
    if (nowSeconds < delegation.data.currentPeriodStartTs) {
      return {
        availableAmount: 0n,
        nextAction: 'revoke-now',
        state: 'not-started',
      };
    }
    const available = recurringAvailableNow(
      delegation.data.amountPerPeriod,
      delegation.data.amountPulledInPeriod,
      delegation.data.currentPeriodStartTs,
      delegation.data.periodLengthS,
      delegation.data.expiryTs,
      nowSeconds,
    );
    return {
      availableAmount: available,
      nextAction: 'revoke-now',
      state: available > 0n ? 'active' : 'period-spent',
    };
  }

  const expiresAtTs = delegation.data.expiresAtTs;
  if (expiresAtTs !== 0n && nowSeconds >= expiresAtTs) {
    return {
      availableAmount: 0n,
      nextAction: 'revoke-now',
      state: 'cancelled',
    };
  }

  const waitingForPeriodEnd =
    expiresAtTs !== 0n && nowSeconds < expiresAtTs;
  if (!plan) {
    return {
      availableAmount: 0n,
      nextAction: waitingForPeriodEnd ? null : 'cancel-subscription',
      state: waitingForPeriodEnd ? 'cancel-pending' : 'orphaned',
    };
  }
  if (!planTermsMatch(delegation, plan)) {
    return {
      availableAmount: 0n,
      nextAction: waitingForPeriodEnd ? null : 'cancel-subscription',
      state: waitingForPeriodEnd ? 'cancel-pending' : 'plan-mismatch',
    };
  }
  if (plan.data.endTs !== 0n && nowSeconds > plan.data.endTs) {
    return {
      availableAmount: 0n,
      nextAction: waitingForPeriodEnd ? null : 'cancel-subscription',
      state: waitingForPeriodEnd ? 'cancel-pending' : 'plan-ended',
    };
  }

  const available = recurringAvailableNow(
    delegation.data.terms.amount,
    delegation.data.amountPulledInPeriod,
    delegation.data.currentPeriodStartTs,
    delegation.data.terms.periodHours * 3_600n,
    plan.data.endTs,
    nowSeconds,
  );
  return {
    availableAmount: available,
    nextAction: waitingForPeriodEnd ? null : 'cancel-subscription',
    state: waitingForPeriodEnd
      ? 'cancel-pending'
      : available > 0n
        ? 'active'
        : 'period-spent',
  };
}

export function summarizeDelegation(
  delegation: Delegation,
  plan?: Plan,
  nowSeconds: bigint = BigInt(Math.floor(Date.now() / 1_000)),
  prerequisites?: PullPrerequisites,
): AllowanceSummary {
  const lifecycle = classifyDelegation(delegation, plan, nowSeconds);
  const pullBlockers = [
    ...(lifecycle.state === 'unsupported-version'
      ? (['unsupported-delegation-version'] as const)
      : lifecycle.availableAmount === 0n
        ? (['allowance-window-closed'] as const)
        : []),
    ...(prerequisites?.blockers ?? []),
  ].filter(
    (blocker, index, blockers) => blockers.indexOf(blocker) === index,
  );
  const prerequisitesChecked = prerequisites !== undefined;
  const pullRisk: AllowanceSummary['pullRisk'] =
    lifecycle.availableAmount === 0n
      ? 'blocked'
      : prerequisitesChecked
        ? pullBlockers.length === 0
          ? 'no-known-blocker'
          : 'blocked'
        : 'unchecked';
  const maxPotentialPullAmount =
    lifecycle.availableAmount === 0n
      ? '0'
      : !prerequisitesChecked
        ? null
        : pullRisk === 'no-known-blocker' &&
            prerequisites.tokenBalance !== null &&
            prerequisites.delegatedAmount !== null
          ? String(
              [
                lifecycle.availableAmount,
                prerequisites.tokenBalance,
                prerequisites.delegatedAmount,
              ].reduce((smallest, value) =>
                value < smallest ? value : smallest,
              ),
            )
          : '0';
  const shared = {
    address: String(delegation.address),
    allowanceWindowOpen: lifecycle.availableAmount > 0n,
    authorityStatus: prerequisites?.authorityStatus ?? 'unchecked',
    delegatee: String(delegation.data.header.delegatee),
    delegator: String(delegation.data.header.delegator),
    maxPotentialPullAmount,
    nextAction: lifecycle.nextAction,
    pullBlockers,
    pullRisk,
    state: lifecycle.state,
    tokenAccountStatus:
      prerequisites?.tokenAccountStatus ?? 'unchecked',
  };

  switch (delegation.kind) {
    case 'fixed': {
      const { data } = delegation;
      return {
        ...shared,
        amount: asString(data.amount),
        expiryTs: asString(data.expiryTs),
        kind: 'fixed',
        mint: String(data.mint),
        periodLengthS: null,
        plan: null,
        planMetadata: null,
      };
    }
    case 'recurring': {
      const { data } = delegation;
      return {
        ...shared,
        amount: asString(data.amountPerPeriod),
        expiryTs: asString(data.expiryTs),
        kind: 'recurring',
        mint: String(data.mint),
        periodLengthS: asString(data.periodLengthS),
        plan: null,
        planMetadata: null,
      };
    }
    case 'subscription': {
      const { data } = delegation;
      return {
        ...shared,
        amount: asString(data.terms.amount),
        expiryTs: asString(data.expiresAtTs),
        kind: 'subscription',
        mint: plan ? String(plan.data.mint) : null,
        periodLengthS: asString(data.terms.periodHours * 3_600n),
        plan: String(data.header.delegatee),
        planMetadata: plan
          ? {
              endTs: String(plan.data.endTs),
              metadataUri: cleanMetadataUri(plan.data.metadataUri),
              owner: String(plan.owner),
              status:
                plan.status === 1
                  ? 'active'
                  : plan.status === 0
                    ? 'sunset'
                    : 'unknown',
            }
          : null,
      };
    }
  }
}

export interface AuthoritySnapshot {
  data: SubscriptionAuthority;
  programAddress: string;
}

export interface InspectionTarget {
  allowance: string;
  authorityAddress: Address | null;
  authorityAddressCanonical: boolean;
  authorityBump: number | null;
  delegation: Delegation;
  mint: Address | null;
}

export interface ParsedTokenSnapshot {
  amount: bigint;
  delegate: string | null;
  delegatedAmount: bigint;
  mint: string;
  owner: string;
  state: 'frozen' | 'initialized' | 'uninitialized';
  tokenProgram: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  );
}

function parseUnsignedRpcAmount(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    return null;
  }
  return BigInt(value);
}

function parseTokenAccountSnapshot(
  account: { data: unknown; owner: unknown } | null,
): ParsedTokenSnapshot | null {
  if (
    account === null ||
    typeof account.owner !== 'string' ||
    !isRecord(account.data) ||
    !isRecord(account.data.parsed)
  ) {
    return null;
  }
  const parsed = account.data.parsed;
  if (parsed.type !== 'account' || !isRecord(parsed.info)) return null;
  const info = parsed.info;
  const tokenAmount = isRecord(info.tokenAmount)
    ? info.tokenAmount
    : null;
  const amount = parseUnsignedRpcAmount(tokenAmount?.amount);
  const delegatedAmountRecord = isRecord(info.delegatedAmount)
    ? info.delegatedAmount
    : null;
  const delegate =
    typeof info.delegate === 'string'
      ? info.delegate
      : info.delegate === undefined || info.delegate === null
        ? null
        : false;
  const delegatedAmount =
    delegate === null
      ? 0n
      : parseUnsignedRpcAmount(delegatedAmountRecord?.amount);
  if (
    amount === null ||
    delegatedAmount === null ||
    typeof info.mint !== 'string' ||
    typeof info.owner !== 'string' ||
    delegate === false ||
    (info.state !== 'frozen' &&
      info.state !== 'initialized' &&
      info.state !== 'uninitialized')
  ) {
    return null;
  }
  return {
    amount,
    delegate,
    delegatedAmount,
    mint: info.mint,
    owner: info.owner,
    state: info.state,
    tokenProgram: String(account.owner),
  };
}

function mintForDelegation(
  delegation: Delegation,
  plan: Plan | undefined,
): Address | null {
  if (delegation.kind === 'fixed' || delegation.kind === 'recurring') {
    return delegation.data.mint;
  }
  return plan?.data.mint ?? null;
}

async function buildInspectionTargets(
  delegations: readonly Delegation[],
  planByAddress: ReadonlyMap<string, Plan>,
): Promise<InspectionTarget[]> {
  return Promise.all(
    delegations.map(async (delegation) => {
      const plan =
        delegation.kind === 'subscription'
          ? planByAddress.get(String(delegation.data.header.delegatee))
          : undefined;
      const mint = mintForDelegation(delegation, plan);
      if (mint === null) {
        return {
          allowance: String(delegation.address),
          authorityAddress: null,
          authorityAddressCanonical: false,
          authorityBump: null,
          delegation,
          mint: null,
        };
      }
      const [canonicalAuthority, authorityBump] =
        await findSubscriptionAuthorityPda({
          tokenMint: mint,
          user: delegation.data.header.delegator,
        });
      const recordedAuthority =
        delegation.kind === 'subscription'
          ? canonicalAuthority
          : delegation.data.subscriptionAuthority;
      return {
        allowance: String(delegation.address),
        authorityAddress: canonicalAuthority,
        authorityAddressCanonical:
          String(recordedAuthority) === String(canonicalAuthority),
        authorityBump,
        delegation,
        mint,
      };
    }),
  );
}

async function fetchAuthoritySnapshots(
  rpc: SolanaRpc,
  authorityAddresses: readonly Address[],
  minContextSlot?: ContextSlot,
): Promise<Map<string, AuthoritySnapshot | null>> {
  const snapshots = new Map<string, AuthoritySnapshot | null>();
  for (
    let offset = 0;
    offset < authorityAddresses.length;
    offset += MULTIPLE_ACCOUNTS_BATCH_SIZE
  ) {
    const batch = authorityAddresses.slice(
      offset,
      offset + MULTIPLE_ACCOUNTS_BATCH_SIZE,
    );
    const accounts = await fetchAllMaybeSubscriptionAuthority(
      rpc,
      [...batch],
      {
        commitment: 'confirmed',
        ...(minContextSlot === undefined ? {} : { minContextSlot }),
      },
    );
    accounts.forEach((account, index) => {
      const authorityAddress = batch[index];
      if (authorityAddress === undefined) return;
      snapshots.set(
        String(authorityAddress),
        account.exists
          ? {
              data: account.data,
              programAddress: String(account.programAddress),
            }
          : null,
      );
    });
  }
  return snapshots;
}

async function fetchMintPrograms(
  rpc: SolanaRpc,
  mintAddresses: readonly Address[],
  minContextSlot?: ContextSlot,
): Promise<Map<string, Address | null>> {
  const programs = new Map<string, Address | null>();
  for (
    let offset = 0;
    offset < mintAddresses.length;
    offset += MULTIPLE_ACCOUNTS_BATCH_SIZE
  ) {
    const batch = mintAddresses.slice(
      offset,
      offset + MULTIPLE_ACCOUNTS_BATCH_SIZE,
    );
    const { value } = await rpc
      .getMultipleAccounts(batch, {
        commitment: 'confirmed',
        dataSlice: { length: 0, offset: 0 },
        encoding: 'base64',
        ...(minContextSlot === undefined ? {} : { minContextSlot }),
      })
      .send();
    value.forEach((account, index) => {
      const mintAddress = batch[index];
      if (mintAddress !== undefined) {
        programs.set(
          String(mintAddress),
          account === null ? null : account.owner,
        );
      }
    });
  }
  return programs;
}

async function fetchTokenSnapshots(
  rpc: SolanaRpc,
  tokenAddresses: readonly Address[],
  minContextSlot?: ContextSlot,
): Promise<Map<string, ParsedTokenSnapshot | null>> {
  const snapshots = new Map<string, ParsedTokenSnapshot | null>();
  for (
    let offset = 0;
    offset < tokenAddresses.length;
    offset += MULTIPLE_ACCOUNTS_BATCH_SIZE
  ) {
    const batch = tokenAddresses.slice(
      offset,
      offset + MULTIPLE_ACCOUNTS_BATCH_SIZE,
    );
    const { value } = await rpc
      .getMultipleAccounts(batch, {
        commitment: 'confirmed',
        encoding: 'jsonParsed',
        ...(minContextSlot === undefined ? {} : { minContextSlot }),
      })
      .send();
    value.forEach((account, index) => {
      const tokenAddress = batch[index];
      if (tokenAddress !== undefined) {
        snapshots.set(
          String(tokenAddress),
          parseTokenAccountSnapshot(account),
        );
      }
    });
  }
  return snapshots;
}

export function authorityInspection(
  target: InspectionTarget,
  authoritySnapshots: ReadonlyMap<string, AuthoritySnapshot | null>,
): {
  blockers: PullBlocker[];
  status: AuthorityStatus;
} {
  if (target.mint === null || target.authorityAddress === null) {
    return {
      blockers: ['authority-unresolved'],
      status: 'unresolved',
    };
  }
  if (!target.authorityAddressCanonical) {
    return {
      blockers: ['authority-invalid'],
      status: 'invalid',
    };
  }
  const snapshot = authoritySnapshots.get(
    String(target.authorityAddress),
  );
  if (snapshot === null || snapshot === undefined) {
    return {
      blockers: ['authority-missing'],
      status: 'missing',
    };
  }
  if (
    snapshot.programAddress !== SUBSCRIPTIONS_PROGRAM_ADDRESS ||
    String(snapshot.data.user) !==
      String(target.delegation.data.header.delegator) ||
    String(snapshot.data.tokenMint) !== String(target.mint) ||
    snapshot.data.bump !== target.authorityBump
  ) {
    return {
      blockers: ['authority-invalid'],
      status: 'invalid',
    };
  }
  if (
    snapshot.data.initId !== target.delegation.data.header.initId
  ) {
    return {
      blockers: ['authority-stale'],
      status: 'stale',
    };
  }
  return { blockers: [], status: 'valid' };
}

export function tokenInspection(
  target: InspectionTarget,
  tokenProgram: Address | null | undefined,
  tokenAddress: Address | null,
  tokenSnapshots: ReadonlyMap<string, ParsedTokenSnapshot | null>,
): {
  blockers: PullBlocker[];
  delegatedAmount: bigint | null;
  status: TokenAccountStatus;
  tokenBalance: bigint | null;
} {
  if (target.mint === null || tokenProgram === null) {
    return {
      blockers: ['mint-missing'],
      delegatedAmount: null,
      status: 'mint-missing',
      tokenBalance: null,
    };
  }
  if (
    tokenProgram === undefined ||
    (String(tokenProgram) !== String(TOKEN_PROGRAM_ADDRESS) &&
      String(tokenProgram) !== String(TOKEN_2022_PROGRAM_ADDRESS))
  ) {
    return {
      blockers: ['token-program-unsupported'],
      delegatedAmount: null,
      status: 'unsupported-program',
      tokenBalance: null,
    };
  }
  if (tokenAddress === null) {
    return {
      blockers: ['token-account-invalid'],
      delegatedAmount: null,
      status: 'invalid',
      tokenBalance: null,
    };
  }
  const snapshot = tokenSnapshots.get(String(tokenAddress));
  if (snapshot === undefined || snapshot === null) {
    return {
      blockers: ['token-account-missing'],
      delegatedAmount: null,
      status: 'missing',
      tokenBalance: null,
    };
  }
  if (
    snapshot.owner !==
      String(target.delegation.data.header.delegator) ||
    snapshot.mint !== String(target.mint) ||
    snapshot.tokenProgram !== String(tokenProgram)
  ) {
    return {
      blockers: ['token-account-invalid'],
      delegatedAmount: snapshot.delegatedAmount,
      status: 'invalid',
      tokenBalance: snapshot.amount,
    };
  }
  if (snapshot.state === 'frozen') {
    return {
      blockers: ['token-account-frozen'],
      delegatedAmount: snapshot.delegatedAmount,
      status: 'frozen',
      tokenBalance: snapshot.amount,
    };
  }
  if (snapshot.state === 'uninitialized') {
    return {
      blockers: ['token-account-uninitialized'],
      delegatedAmount: snapshot.delegatedAmount,
      status: 'uninitialized',
      tokenBalance: snapshot.amount,
    };
  }
  if (snapshot.delegate === null) {
    return {
      blockers: ['token-delegate-missing'],
      delegatedAmount: snapshot.delegatedAmount,
      status: 'delegate-missing',
      tokenBalance: snapshot.amount,
    };
  }
  if (
    target.authorityAddress === null ||
    snapshot.delegate !== String(target.authorityAddress)
  ) {
    return {
      blockers: ['token-delegate-mismatch'],
      delegatedAmount: snapshot.delegatedAmount,
      status: 'delegate-mismatch',
      tokenBalance: snapshot.amount,
    };
  }
  if (snapshot.delegatedAmount === 0n) {
    return {
      blockers: ['token-delegated-amount-zero'],
      delegatedAmount: 0n,
      status: 'zero-delegated',
      tokenBalance: snapshot.amount,
    };
  }
  if (snapshot.amount === 0n) {
    return {
      blockers: ['token-balance-zero'],
      delegatedAmount: snapshot.delegatedAmount,
      status: 'zero-balance',
      tokenBalance: 0n,
    };
  }
  return {
    blockers: [],
    delegatedAmount: snapshot.delegatedAmount,
    status: 'ready',
    tokenBalance: snapshot.amount,
  };
}

async function inspectPullPrerequisites(
  rpc: SolanaRpc,
  delegations: readonly Delegation[],
  planByAddress: ReadonlyMap<string, Plan>,
  minContextSlot?: ContextSlot,
): Promise<Map<string, PullPrerequisites>> {
  const targets = await buildInspectionTargets(
    delegations,
    planByAddress,
  );
  const authorityAddresses = [
    ...new Map(
      targets.flatMap((target) =>
        target.authorityAddress === null
          ? []
          : [[String(target.authorityAddress), target.authorityAddress]],
      ),
    ).values(),
  ];
  const mintAddresses = [
    ...new Map(
      targets.flatMap((target) =>
        target.mint === null
          ? []
          : [[String(target.mint), target.mint]],
      ),
    ).values(),
  ];
  const [authoritySnapshots, mintPrograms] = await Promise.all([
    fetchAuthoritySnapshots(rpc, authorityAddresses, minContextSlot),
    fetchMintPrograms(rpc, mintAddresses, minContextSlot),
  ]);

  const tokenAddressByMint = new Map<string, Address | null>();
  for (const mint of mintAddresses) {
    const tokenProgram = mintPrograms.get(String(mint));
    if (
      tokenProgram === null ||
      tokenProgram === undefined ||
      (String(tokenProgram) !== String(TOKEN_PROGRAM_ADDRESS) &&
        String(tokenProgram) !== String(TOKEN_2022_PROGRAM_ADDRESS))
    ) {
      tokenAddressByMint.set(String(mint), null);
      continue;
    }
    const delegator = targets.find(
      (target) => String(target.mint) === String(mint),
    )?.delegation.data.header.delegator;
    if (delegator === undefined) {
      tokenAddressByMint.set(String(mint), null);
      continue;
    }
    const [tokenAddress] = await findAssociatedTokenPda({
      mint,
      owner: delegator,
      tokenProgram,
    });
    tokenAddressByMint.set(String(mint), tokenAddress);
  }
  const tokenAddresses = [
    ...new Map(
      [...tokenAddressByMint.values()].flatMap((tokenAddress) =>
        tokenAddress === null
          ? []
          : [[String(tokenAddress), tokenAddress]],
      ),
    ).values(),
  ];
  const tokenSnapshots = await fetchTokenSnapshots(
    rpc,
    tokenAddresses,
    minContextSlot,
  );
  const prerequisites = new Map<string, PullPrerequisites>();

  for (const target of targets) {
    const authority = authorityInspection(target, authoritySnapshots);
    const mintKey = target.mint === null ? null : String(target.mint);
    const token = tokenInspection(
      target,
      mintKey === null ? null : mintPrograms.get(mintKey),
      mintKey === null
        ? null
        : (tokenAddressByMint.get(mintKey) ?? null),
      tokenSnapshots,
    );
    prerequisites.set(target.allowance, {
      authorityStatus: authority.status,
      blockers: [...authority.blockers, ...token.blockers],
      delegatedAmount: token.delegatedAmount,
      tokenAccountStatus: token.status,
      tokenBalance: token.tokenBalance,
    });
  }
  return prerequisites;
}

export async function scanWallet(
  rpcUrl: string,
  wallet: string,
  network: SupportedNetwork,
  options: ScanWalletOptions = {},
): Promise<WalletScan> {
  const walletAddress = address(wallet);
  const rpc = createSolanaRpc(rpcUrl);
  await assertRpcNetwork(rpc, network);
  const clock =
    options.nowSeconds === undefined
      ? await fetchSysvarClock(rpc, { commitment: 'confirmed' })
      : null;
  const delegations = await fetchDelegationsByDelegator(rpc, walletAddress);
  const planAddresses = [
    ...new Set(
      delegations.flatMap((delegation) =>
        delegation.kind === 'subscription'
          ? [String(delegation.data.header.delegatee)]
          : [],
      ),
    ),
  ].map(address);
  const planByAddress = new Map<string, Plan>();

  for (let offset = 0; offset < planAddresses.length; offset += 100) {
    const plans = await fetchAllMaybePlan(
      rpc,
      planAddresses.slice(offset, offset + 100),
      {
        commitment: 'confirmed',
        ...(clock === null ? {} : { minContextSlot: clock.slot }),
      },
    );
    for (const plan of plans) {
      if (plan.exists) {
        planByAddress.set(String(plan.address), plan.data);
      }
    }
  }
  const nowSeconds =
    options.nowSeconds ?? BigInt(clock?.unixTimestamp ?? 0n);
  const allEntries = delegations.map((delegation) => {
    const plan =
      delegation.kind === 'subscription'
        ? planByAddress.get(String(delegation.data.header.delegatee))
        : undefined;
    return {
      delegation,
      plan,
      summary: summarizeDelegation(delegation, plan, nowSeconds),
    };
  });
  allEntries.sort((left, right) => {
    if (
      left.summary.allowanceWindowOpen !==
      right.summary.allowanceWindowOpen
    ) {
      return left.summary.allowanceWindowOpen ? -1 : 1;
    }
    if (
      (left.summary.nextAction === null) !==
      (right.summary.nextAction === null)
    ) {
      return left.summary.nextAction === null ? 1 : -1;
    }
    return left.summary.address.localeCompare(right.summary.address);
  });

  const offset = normalizePageInteger(options.offset, 0, 'offset');
  const limit = Math.min(
    normalizePageInteger(options.limit, DEFAULT_SCAN_LIMIT, 'limit'),
    MAX_SCAN_LIMIT,
  );
  const pageEntries = allEntries.slice(offset, offset + limit);
  const prerequisiteByAllowance = await inspectPullPrerequisites(
    rpc,
    pageEntries.map((entry) => entry.delegation),
    planByAddress,
    clock?.slot,
  );
  const allowances = pageEntries.map((entry) =>
    summarizeDelegation(
      entry.delegation,
      entry.plan,
      nowSeconds,
      prerequisiteByAllowance.get(String(entry.delegation.address)),
    ),
  );
  const nextOffset =
    offset + allowances.length < allEntries.length
      ? offset + allowances.length
      : null;

  return {
    allowances,
    checkedAt: new Date().toISOString(),
    count: allEntries.length,
    network,
    nextOffset,
    offset,
    program: SUBSCRIPTIONS_PROGRAM_ADDRESS,
    returnedCount: allowances.length,
    truncated: nextOffset !== null,
    wallet: String(walletAddress),
  };
}

function normalizePageInteger(
  value: number | undefined,
  fallback: number,
  field: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${field} must be a non-negative integer`);
  }
  if (field === 'limit' && value === 0) {
    throw new Error('limit must be greater than zero');
  }
  return value;
}

export function selectOwnedDelegation(
  delegations: readonly Delegation[],
  wallet: Address,
  allowance: Address,
): Delegation {
  const match = delegations.find(
    (candidate) => String(candidate.address) === String(allowance),
  );
  if (!match) {
    throw new Error(
      `Allowance ${allowance} was not found among delegations owned by ${wallet}`,
    );
  }
  if (String(match.data.header.delegator) !== String(wallet)) {
    throw new Error('Refusing to prepare an action for a different delegator');
  }
  return match;
}

export async function buildCancellationInstruction(
  delegation: Delegation,
  owner: ReturnType<typeof createNoopSigner>,
  action: CancellationMode,
): Promise<Instruction> {
  if (delegation.kind === 'subscription') {
    if (action === 'cancel-subscription') {
      return getCancelSubscriptionOverlayInstructionAsync({
        planPda: delegation.data.header.delegatee,
        subscriber: owner,
        subscriptionPda: delegation.address,
      });
    }
    const payer = delegation.data.header.payer;
    return getRevokeSubscriptionOverlayInstruction({
      authority: owner,
      planPda: delegation.data.header.delegatee,
      subscriptionPda: delegation.address,
      ...(String(payer) === String(owner.address) ? {} : { receiver: payer }),
    });
  }

  if (action !== 'revoke-now') {
    throw new Error('Fixed and recurring delegations only support revoke-now');
  }
  const payer = delegation.data.header.payer;
  return getRevokeDelegationOverlayInstruction({
    authority: owner,
    delegationAccount: delegation.address,
    ...(String(payer) === String(owner.address) ? {} : { receiver: payer }),
  });
}

async function simulateUnsigned(
  rpc: SolanaRpc,
  transaction: Base64EncodedWireTransaction,
  minContextSlot: ContextSlot,
): Promise<PreparedCancellation['simulation']> {
  const result = await rpc
    .simulateTransaction(transaction, {
      commitment: 'confirmed',
      encoding: 'base64',
      minContextSlot,
      sigVerify: false,
    })
    .send();

  return {
    error: result.value.err,
    logs: result.value.logs ?? [],
    unitsConsumed:
      result.value.unitsConsumed === undefined
        ? null
        : String(result.value.unitsConsumed),
  };
}

export async function prepareCancellation(
  rpcUrl: string,
  wallet: string,
  allowance: string,
  network: SupportedNetwork,
): Promise<PreparedCancellation> {
  const rpc = createSolanaRpc(rpcUrl);
  await assertRpcNetwork(rpc, network);
  const clock = await fetchSysvarClock(rpc, {
    commitment: 'confirmed',
  });
  const walletAddress = address(wallet);
  const allowanceAddress = address(allowance);
  const delegations = await fetchDelegationsByDelegator(rpc, walletAddress);
  const delegation = selectOwnedDelegation(
    delegations,
    walletAddress,
    allowanceAddress,
  );
  const owner = createNoopSigner(walletAddress);
  const plan =
    delegation.kind === 'subscription'
      ? await fetchMaybePlan(rpc, delegation.data.header.delegatee, {
          commitment: 'confirmed',
          minContextSlot: clock.slot,
        })
      : null;
  const planByAddress = new Map<string, Plan>();
  if (delegation.kind === 'subscription' && plan?.exists) {
    planByAddress.set(
      String(delegation.data.header.delegatee),
      plan.data,
    );
  }
  const prerequisiteByAllowance = await inspectPullPrerequisites(
    rpc,
    [delegation],
    planByAddress,
    clock.slot,
  );
  const allowanceSummary = summarizeDelegation(
    delegation,
    plan?.exists ? plan.data : undefined,
    BigInt(clock.unixTimestamp),
    prerequisiteByAllowance.get(String(delegation.address)),
  );
  if (allowanceSummary.nextAction === null) {
    throw new Error(
      `No cancellation transaction is currently valid for allowance ${allowanceAddress}; state is ${allowanceSummary.state} and period-end expiry is ${allowanceSummary.expiryTs}`,
    );
  }
  const action = allowanceSummary.nextAction;
  const instruction = await buildCancellationInstruction(
    delegation,
    owner,
    action,
  );
  const { value: latestBlockhash } = await rpc
    .getLatestBlockhash({
      commitment: 'confirmed',
      minContextSlot: clock.slot,
    })
    .send();

  const transactionMessage = pipe(
    createTransactionMessage({ version: 0 }),
    (message) => setTransactionMessageFeePayer(walletAddress, message),
    (message) =>
      setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, message),
    (message) => appendTransactionMessageInstruction(instruction, message),
  );
  const transaction = getBase64EncodedWireTransaction(
    compileTransaction(transactionMessage),
  );
  const simulation = await simulateUnsigned(
    rpc,
    transaction,
    clock.slot,
  );

  if (simulation.error !== null) {
    throw new Error(
      `Cancellation simulation failed: ${JSON.stringify(simulation.error)}\n${simulation.logs.join('\n')}`,
    );
  }

  return {
    action,
    allowance: allowanceSummary,
    blockhash: String(latestBlockhash.blockhash),
    lastValidBlockHeight: String(latestBlockhash.lastValidBlockHeight),
    message:
      action === 'cancel-subscription'
        ? 'Record subscription cancellation. The program sets expiresAtTs to the earlier of the next billing boundary or one second after an inclusive plan end; missing or mismatched plans can expire immediately. Rescan the recorded expiry, then revoke the account when eligible.'
        : 'Revoke this allowance immediately.',
    network,
    simulation,
    transaction,
    transactionIntentHash: hashWireTransactionIntent(transaction),
    wallet: String(walletAddress),
  };
}

function explorerUrl(transactionSignature: string, network: string): string {
  const cluster = network === 'mainnet' ? '' : `?cluster=${network}`;
  return `https://explorer.solana.com/tx/${transactionSignature}${cluster}`;
}

export async function getCancellationReceipt(
  rpcUrl: string,
  wallet: string,
  allowance: string,
  transactionSignature: string,
  network: SupportedNetwork,
  action: CancellationMode,
  expectedMessageHash: string,
): Promise<CancellationReceipt> {
  const rpc = createSolanaRpc(rpcUrl);
  await assertRpcNetwork(rpc, network);
  const walletAddress = address(wallet);
  const allowanceAddress = address(allowance);
  const checkedSignature: Signature = signature(transactionSignature);
  const { value } = await rpc
    .getSignatureStatuses([checkedSignature], {
      searchTransactionHistory: true,
    })
    .send();
  const status = value[0] ?? null;

  let stillPresent: boolean | null = null;
  let transactionMatched = false;
  let postconditionVerified = false;
  const finalizedTransaction =
    status?.confirmationStatus === 'finalized' && status.err === null
      ? await rpc
          .getTransaction(checkedSignature, {
            commitment: 'finalized',
            encoding: 'base64',
            maxSupportedTransactionVersion: 0,
          })
          .send()
      : null;

  if (finalizedTransaction?.meta?.err === null) {
    const [wireTransaction, encoding] = finalizedTransaction.transaction;
    transactionMatched =
      encoding === 'base64' &&
      verifyFinalizedWireTransactionIntent(
        wireTransaction,
        expectedMessageHash,
      );
  }

  if (transactionMatched && finalizedTransaction) {
    if (action === 'revoke-now') {
      const { value: accountInfo } = await rpc
        .getAccountInfo(allowanceAddress, {
          commitment: 'finalized',
          dataSlice: { length: 0, offset: 0 },
          encoding: 'base64',
          minContextSlot: finalizedTransaction.slot,
        })
        .send();
      stillPresent = accountInfo !== null;
      postconditionVerified = stillPresent === false;
    } else {
      const subscription = await fetchMaybeSubscriptionDelegation(
        rpc,
        allowanceAddress,
        {
          commitment: 'finalized',
          minContextSlot: finalizedTransaction.slot,
        },
      );
      stillPresent = subscription.exists;
      postconditionVerified =
        subscription.exists &&
        String(subscription.programAddress) ===
          SUBSCRIPTIONS_PROGRAM_ADDRESS &&
        String(subscription.data.header.delegator) === String(walletAddress) &&
        subscription.data.expiresAtTs > 0n;
    }
  }

  return {
    action,
    allowanceAddress: String(allowanceAddress),
    checkedAt: new Date().toISOString(),
    confirmationStatus: status?.confirmationStatus ?? null,
    error: status?.err ?? null,
    explorerUrl: explorerUrl(transactionSignature, network),
    finalized: status?.confirmationStatus === 'finalized',
    postconditionVerified,
    signature: String(checkedSignature),
    stillPresent,
    transactionFound: finalizedTransaction !== null,
    transactionMatched,
    verified:
      status?.confirmationStatus === 'finalized' &&
      status.err === null &&
      transactionMatched &&
      postconditionVerified,
    wallet: String(walletAddress),
  };
}
