import assert from 'node:assert/strict';
import { test } from 'node:test';

import { address, createNoopSigner } from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import type {
  Delegation,
  Plan,
} from '@solana/subscriptions';

import {
  authorityInspection,
  buildCancellationInstruction,
  type InspectionTarget,
  summarizeDelegation,
  tokenInspection,
} from '../src/solana.js';
import { SUBSCRIPTIONS_PROGRAM_ADDRESS } from '../src/constants.js';

const OWNER = address('11111111111111111111111111111111');
const DELEGATEE = address(
  'BPFLoaderUpgradeab1e11111111111111111111111',
);
const PAYER = address('SysvarRent111111111111111111111111111111111');
const ALLOWANCE = address(
  'Stake11111111111111111111111111111111111111',
);
const MINT = address('So11111111111111111111111111111111111111112');

const header = {
  bump: 1,
  delegatee: DELEGATEE,
  delegator: OWNER,
  discriminator: 3,
  initId: 1n,
  payer: PAYER,
  version: 1,
};

function fixed(overrides: { amount?: bigint; expiryTs?: bigint } = {}):
  Extract<Delegation, { kind: 'fixed' }> {
  return {
    address: ALLOWANCE,
    data: {
      amount: overrides.amount ?? 100n,
      expiryTs: overrides.expiryTs ?? 0n,
      header,
      mint: MINT,
      subscriptionAuthority: DELEGATEE,
    },
    kind: 'fixed',
  };
}

function recurring(
  overrides: {
    amountPulledInPeriod?: bigint;
    currentPeriodStartTs?: bigint;
    expiryTs?: bigint;
  } = {},
): Extract<Delegation, { kind: 'recurring' }> {
  return {
    address: ALLOWANCE,
    data: {
      amountPerPeriod: 100n,
      amountPulledInPeriod:
        overrides.amountPulledInPeriod ?? 0n,
      currentPeriodStartTs:
        overrides.currentPeriodStartTs ?? 100n,
      expiryTs: overrides.expiryTs ?? 0n,
      header,
      mint: MINT,
      periodLengthS: 10n,
      subscriptionAuthority: DELEGATEE,
    },
    kind: 'recurring',
  };
}

function subscription(
  expiresAtTs = 0n,
): Extract<Delegation, { kind: 'subscription' }> {
  return {
    address: ALLOWANCE,
    data: {
      amountPulledInPeriod: 0n,
      currentPeriodStartTs: 100n,
      expiresAtTs,
      header,
      terms: {
        amount: 100n,
        createdAt: 50n,
        periodHours: 1n,
      },
    },
    kind: 'subscription',
  };
}

function plan(
  overrides: {
    amount?: bigint;
    endTs?: bigint;
  } = {},
): Plan {
  return {
    bump: 1,
    data: {
      destinations: [],
      endTs: overrides.endTs ?? 0n,
      metadataUri: '',
      mint: MINT,
      planId: 1n,
      pullers: [],
      terms: {
        amount: overrides.amount ?? 100n,
        createdAt: 50n,
        periodHours: 1n,
      },
    },
    discriminator: 1,
    owner: DELEGATEE,
    status: 1,
  };
}

test('fixed expiry uses the deployed program’s inclusive boundary', () => {
  const atBoundary = summarizeDelegation(
    fixed({ expiryTs: 100n }),
    undefined,
    100n,
  );
  assert.equal(atBoundary.state, 'active');
  assert.equal(atBoundary.allowanceWindowOpen, true);

  const afterBoundary = summarizeDelegation(
    fixed({ expiryTs: 100n }),
    undefined,
    101n,
  );
  assert.equal(afterBoundary.state, 'expired');
  assert.equal(afterBoundary.allowanceWindowOpen, false);
  assert.equal(afterBoundary.nextAction, 'revoke-now');
});

test('unsupported delegation versions fail closed', () => {
  const unsupported = fixed();
  unsupported.data.header = {
    ...unsupported.data.header,
    version: 2,
  };
  const summary = summarizeDelegation(
    unsupported,
    undefined,
    100n,
  );
  assert.equal(summary.state, 'unsupported-version');
  assert.equal(summary.allowanceWindowOpen, false);
  assert.equal(summary.nextAction, 'revoke-now');
  assert.deepEqual(summary.pullBlockers, [
    'unsupported-delegation-version',
  ]);

  const activeSubscription = subscription();
  activeSubscription.data.header = {
    ...activeSubscription.data.header,
    version: 2,
  };
  assert.equal(
    summarizeDelegation(
      activeSubscription,
      plan(),
      100n,
    ).nextAction,
    null,
  );

  const elapsedSubscription = subscription(90n);
  elapsedSubscription.data.header = {
    ...elapsedSubscription.data.header,
    version: 2,
  };
  assert.equal(
    summarizeDelegation(
      elapsedSubscription,
      plan(),
      100n,
    ).nextAction,
    'revoke-now',
  );
});

test('recurring allowance distinguishes a spent period from rollover', () => {
  const delegation = recurring({ amountPulledInPeriod: 100n });
  const spent = summarizeDelegation(delegation, undefined, 105n);
  assert.equal(spent.state, 'period-spent');
  assert.equal(spent.allowanceWindowOpen, false);

  const rolled = summarizeDelegation(delegation, undefined, 110n);
  assert.equal(rolled.state, 'active');
  assert.equal(rolled.allowanceWindowOpen, true);
});

test('pull risk requires live authority and token prerequisites', () => {
  const unchecked = summarizeDelegation(fixed(), undefined, 100n);
  assert.equal(unchecked.allowanceWindowOpen, true);
  assert.equal(unchecked.pullRisk, 'unchecked');
  assert.equal(unchecked.maxPotentialPullAmount, null);

  const exposed = summarizeDelegation(fixed(), undefined, 100n, {
    authorityStatus: 'valid',
    blockers: [],
    delegatedAmount: 80n,
    tokenAccountStatus: 'ready',
    tokenBalance: 60n,
  });
  assert.equal(exposed.pullRisk, 'no-known-blocker');
  assert.equal(exposed.maxPotentialPullAmount, '60');
  assert.deepEqual(exposed.pullBlockers, []);

  const stale = summarizeDelegation(fixed(), undefined, 100n, {
    authorityStatus: 'stale',
    blockers: ['authority-stale'],
    delegatedAmount: 80n,
    tokenAccountStatus: 'ready',
    tokenBalance: 60n,
  });
  assert.equal(stale.pullRisk, 'blocked');
  assert.equal(stale.maxPotentialPullAmount, '0');
  assert.deepEqual(stale.pullBlockers, ['authority-stale']);
});

test('authority inspection rejects missing, stale, and malformed generations', () => {
  const delegation = fixed();
  const target: InspectionTarget = {
    allowance: String(ALLOWANCE),
    authorityAddress: DELEGATEE,
    authorityAddressCanonical: true,
    authorityBump: 7,
    delegation,
    mint: MINT,
  };
  const validSnapshot = {
    data: {
      bump: 7,
      discriminator: 0,
      initId: delegation.data.header.initId,
      payer: PAYER,
      tokenMint: MINT,
      user: OWNER,
    },
    programAddress: SUBSCRIPTIONS_PROGRAM_ADDRESS,
  };

  assert.deepEqual(
    authorityInspection(
      target,
      new Map([[String(DELEGATEE), validSnapshot]]),
    ),
    { blockers: [], status: 'valid' },
  );
  assert.equal(
    authorityInspection(target, new Map()).status,
    'missing',
  );
  assert.equal(
    authorityInspection(
      target,
      new Map([
        [
          String(DELEGATEE),
          {
            ...validSnapshot,
            data: { ...validSnapshot.data, initId: 2n },
          },
        ],
      ]),
    ).status,
    'stale',
  );
  assert.equal(
    authorityInspection(
      target,
      new Map([
        [
          String(DELEGATEE),
          {
            ...validSnapshot,
            data: { ...validSnapshot.data, bump: 8 },
          },
        ],
      ]),
    ).status,
    'invalid',
  );
});

test('token inspection distinguishes ready, missing delegate, and empty balance', () => {
  const target: InspectionTarget = {
    allowance: String(ALLOWANCE),
    authorityAddress: DELEGATEE,
    authorityAddressCanonical: true,
    authorityBump: 1,
    delegation: fixed(),
    mint: MINT,
  };
  const ready = {
    amount: 60n,
    delegate: String(DELEGATEE),
    delegatedAmount: 80n,
    mint: String(MINT),
    owner: String(OWNER),
    state: 'initialized' as const,
    tokenProgram: String(TOKEN_PROGRAM_ADDRESS),
  };

  assert.equal(
    tokenInspection(
      target,
      TOKEN_PROGRAM_ADDRESS,
      PAYER,
      new Map([[String(PAYER), ready]]),
    ).status,
    'ready',
  );
  assert.equal(
    tokenInspection(
      target,
      TOKEN_PROGRAM_ADDRESS,
      PAYER,
      new Map([
        [String(PAYER), { ...ready, delegate: null }],
      ]),
    ).status,
    'delegate-missing',
  );
  assert.equal(
    tokenInspection(
      target,
      TOKEN_PROGRAM_ADDRESS,
      PAYER,
      new Map([[String(PAYER), { ...ready, amount: 0n }]]),
    ).status,
    'zero-balance',
  );
  assert.equal(
    tokenInspection(
      target,
      TOKEN_PROGRAM_ADDRESS,
      PAYER,
      new Map(),
    ).status,
    'missing',
  );
});

test('a closed allowance remains blocked without token inspection', () => {
  const closed = summarizeDelegation(
    fixed({ amount: 0n }),
    undefined,
    100n,
  );
  assert.equal(closed.pullRisk, 'blocked');
  assert.equal(closed.maxPotentialPullAmount, '0');
  assert.deepEqual(closed.pullBlockers, [
    'allowance-window-closed',
  ]);
});

test('subscription routes active, pending, and elapsed cancellation states', () => {
  const active = summarizeDelegation(subscription(), plan(), 150n);
  assert.equal(active.state, 'active');
  assert.equal(active.nextAction, 'cancel-subscription');

  const pending = summarizeDelegation(
    subscription(200n),
    plan(),
    199n,
  );
  assert.equal(pending.state, 'cancel-pending');
  assert.equal(pending.nextAction, null);

  const elapsed = summarizeDelegation(
    subscription(200n),
    plan(),
    200n,
  );
  assert.equal(elapsed.state, 'cancelled');
  assert.equal(elapsed.allowanceWindowOpen, false);
  assert.equal(elapsed.nextAction, 'revoke-now');
});

test('subscription reports orphaned, mismatched, and ended plans', () => {
  const orphaned = summarizeDelegation(subscription(), undefined, 150n);
  assert.equal(orphaned.state, 'orphaned');
  assert.equal(orphaned.nextAction, 'cancel-subscription');

  const mismatched = summarizeDelegation(
    subscription(),
    plan({ amount: 101n }),
    150n,
  );
  assert.equal(mismatched.state, 'plan-mismatch');
  assert.equal(mismatched.nextAction, 'cancel-subscription');

  const ended = summarizeDelegation(
    subscription(),
    plan({ endTs: 100n }),
    101n,
  );
  assert.equal(ended.state, 'plan-ended');
  assert.equal(ended.nextAction, 'cancel-subscription');
});

test('elapsed subscription uses revoke while active uses cancel', async () => {
  const signer = createNoopSigner(OWNER);
  const cancel = await buildCancellationInstruction(
    subscription(),
    signer,
    'cancel-subscription',
  );
  const revoke = await buildCancellationInstruction(
    subscription(100n),
    signer,
    'revoke-now',
  );

  assert.equal(cancel.data?.[0], 12);
  assert.equal(revoke.data?.[0], 3);
});
