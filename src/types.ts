/**
 * Exact program operation, not a promise about when its state transition
 * takes effect. `cancel-subscription` can expire at the earlier of the next
 * billing boundary or one second after an inclusive plan end, or immediately
 * for a missing/mismatched plan.
 */
export type CancellationMode = 'cancel-subscription' | 'revoke-now';

export type AllowanceState =
  | 'active'
  | 'cancel-pending'
  | 'cancelled'
  | 'exhausted'
  | 'expired'
  | 'not-started'
  | 'orphaned'
  | 'period-spent'
  | 'plan-ended'
  | 'plan-mismatch'
  | 'unsupported-version';

export type AuthorityStatus =
  | 'invalid'
  | 'missing'
  | 'stale'
  | 'unchecked'
  | 'unresolved'
  | 'valid';

export type PullBlocker =
  | 'allowance-window-closed'
  | 'authority-invalid'
  | 'authority-missing'
  | 'authority-stale'
  | 'authority-unresolved'
  | 'mint-missing'
  | 'token-account-frozen'
  | 'token-account-invalid'
  | 'token-account-missing'
  | 'token-account-uninitialized'
  | 'token-balance-zero'
  | 'token-delegate-mismatch'
  | 'token-delegate-missing'
  | 'token-delegated-amount-zero'
  | 'token-program-unsupported'
  | 'unsupported-delegation-version';

export type TokenAccountStatus =
  | 'delegate-mismatch'
  | 'delegate-missing'
  | 'frozen'
  | 'invalid'
  | 'mint-missing'
  | 'missing'
  | 'ready'
  | 'unchecked'
  | 'uninitialized'
  | 'unsupported-program'
  | 'zero-balance'
  | 'zero-delegated';

export type PullRisk = 'blocked' | 'no-known-blocker' | 'unchecked';

export interface PlanMetadataSummary {
  endTs: string;
  metadataUri: string | null;
  owner: string;
  status: 'active' | 'sunset' | 'unknown';
}

export interface AllowanceSummary {
  address: string;
  /**
   * Whether only the on-chain allowance's time, amount, and plan rules leave
   * at least one base unit available. This is not a pullability verdict.
   */
  allowanceWindowOpen: boolean;
  amount: string | null;
  authorityStatus: AuthorityStatus;
  delegatee: string;
  delegator: string;
  expiryTs: string | null;
  kind: 'fixed' | 'recurring' | 'subscription';
  mint: string | null;
  nextAction: CancellationMode | null;
  periodLengthS: string | null;
  plan: string | null;
  planMetadata: PlanMetadataSummary | null;
  /**
   * Upper bound in base units after allowance, token balance, and delegated
   * amount. Null means prerequisites were not checked; "0" means blocked.
   * A positive value is not a guarantee that a concrete merchant transfer
   * will succeed (for example, a dynamic Token-2022 hook can still reject it).
   */
  maxPotentialPullAmount: string | null;
  pullBlockers: PullBlocker[];
  /**
   * "no-known-blocker" means the scanner checked the allowance lifecycle,
   * authority generation, ATA, delegate, delegated amount, balance, and token
   * account state. It intentionally does not claim a specific future merchant
   * transaction or dynamic transfer hook will succeed.
   */
  pullRisk: PullRisk;
  state: AllowanceState;
  tokenAccountStatus: TokenAccountStatus;
}

export interface WalletScan {
  allowances: AllowanceSummary[];
  checkedAt: string;
  count: number;
  network: string;
  nextOffset: number | null;
  offset: number;
  program: string;
  returnedCount: number;
  truncated: boolean;
  wallet: string;
}

export interface PreparedCancellation {
  action: CancellationMode;
  allowance: AllowanceSummary;
  blockhash: string;
  lastValidBlockHeight: string;
  message: string;
  network: string;
  simulation: {
    error: unknown;
    logs: readonly string[];
    unitsConsumed: string | null;
  };
  transaction: string;
  /**
   * Normalized SHA-256 for CLI/manual receipt verification. Only the recent
   * blockhash is excluded; fee payer and every instruction byte remain bound.
   */
  transactionIntentHash: string;
  wallet: string;
}

export interface CancellationReceipt {
  action: CancellationMode;
  allowanceAddress: string;
  checkedAt: string;
  confirmationStatus: string | null;
  error: unknown;
  explorerUrl: string;
  finalized: boolean;
  postconditionVerified: boolean;
  signature: string;
  stillPresent: boolean | null;
  transactionFound: boolean;
  transactionMatched: boolean;
  verified: boolean;
  wallet: string;
}
