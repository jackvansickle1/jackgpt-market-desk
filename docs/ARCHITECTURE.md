# Architecture

## Design goal

CancelProof turns a natural-language request such as “show me what can charge
this wallet” or “prepare a cancellation for this allowance” into a narrow,
reviewable Solana operation without ever becoming a wallet.

The core invariant is:

> An agent may discover and prepare. Only the owner-controlled wallet may sign
> and send.

## Components

```mermaid
flowchart LR
    O[Private operator] --> C[Telegram channel]
    C --> Z[ZeroClaw v0.8.3]
    Z --> S[CancelProof skill]
    S -->|GET/POST, loopback only| A[Local Action API]
    S --> L[Local subscription ledger]
    Z --> R[Renewal cron + supervised SOP]
    A -->|public reads + simulation| RPC[Solana JSON-RPC]
    RPC --> P[Subscriptions program]
    A -->|unsigned transaction| Z
    Z --> O
    O -->|preview + sign + send| W[Owner wallet]
    W --> P
```

The Telegram node is disabled in the checked-in configuration until an
operator supplies a bot token and an allowlisted user/chat pair. The API and
ZeroClaw gateway bind to loopback by default.

### ZeroClaw runtime

`config.toml` defines one `cancelproof` agent with:

- a supervised risk profile;
- a workspace-only file policy;
- a strict tool allowlist;
- no shell, browser, general web, scheduling mutation, or delegation tools;
- an HTTP allowlist containing only `127.0.0.1`;
- a loopback gateway with pairing required;
- one isolated daily renewal watcher;
- one supervised post-cancel-charge SOP.

### CancelProof skill

`shared/skills/cancelproof/cancelproof/SKILL.md` is the behavioral contract. It
defines:

- the trusted API origin;
- the scan, prepare, and receipt sequence;
- a mandatory operator confirmation before transaction preparation;
- the fixed/recurring versus subscription cancellation distinction;
- secret-rejection and untrusted-metadata rules;
- evidence standards for Web2 cancellation records;
- the boundary between draft preparation and external submission.

### Local TypeScript API

The API is built on Node's HTTP server and the official
`@solana/subscriptions` and `@solana/kit` packages. It is intentionally small:

| Route | Behavior | State change |
| --- | --- | --- |
| `GET /health` | Reports network, program family, and no-custody mode | None |
| `GET /api/wallet/:wallet/allowances` | Reads live delegations and returns a bounded public-summary page | None |
| `GET /api/actions/cancel/:allowance` | Returns Solana Action metadata | None |
| `POST /api/actions/cancel/:allowance` | Selects an owned delegation, builds and simulates an unsigned cancellation | None |
| `POST /api/actions/receipt?intent=...` | Verifies an authenticated intent, finalized transaction, and action-specific state | None |
| `GET /actions.json` | Publishes the Action route mapping | None |

There is deliberately no signing key loader, wallet adapter, transaction sender,
or merchant payment path.

### Solana program

CancelProof targets the canonical Subscriptions Delegation Program:

```text
De1egAFMkMWZSN5rYXRj9CAdheBamobVNubTsi9avR44
```

The public program supports fixed delegations, recurring delegations, and
subscription plans. CancelProof maps SDK results to a fixed public-summary
schema. API responses never include the raw decoded account or SDK object.

## Read flow

1. The operator stores or supplies a public wallet address.
2. The agent calls the loopback allowance endpoint.
3. The API validates the address, verifies that RPC genesis matches the named
   network, reads the cluster Clock sysvar, and fetches delegations whose
   `delegator` matches it.
4. The API classifies program lifecycle state and reports
   `allowanceWindowOpen`. This flag evaluates only the program's time, amount,
   cancellation, and plan rules; it is not a pullability verdict.
5. The API sorts by allowance lifecycle, actionability, and address, then
   selects a bounded page: five entries by default, at most twenty, with
   `offset`, `nextOffset`, `count`, and `truncated`.
6. Only the returned page receives the costlier live prerequisite enrichment.
   The API requires downstream batched reads to be at least as new as the Clock
   slot and validates the canonical authority PDA, stored bump and generation,
   and associated token account:
   mint program, owner, mint, initialization/frozen state, delegate, delegated
   amount, and balance.
   Unsupported versions are pull-blocked; only version-agnostic `revoke-now`
   remains available for fixed/recurring accounts and elapsed subscriptions.
7. The page returns `pullRisk`, `pullBlockers`, authority/token-account
   statuses, and base-unit `maxPotentialPullAmount`. `no-known-blocker` means
   those current prerequisites passed; it does not promise that a future
   transfer or dynamic Token-2022 hook will succeed.
8. Each entry contains public addresses, raw token base units, expiry, period,
   lifecycle state, and the currently supported next action. It does not
   contain raw decoded account data.
9. The agent reports unknown token decimals or merchant identity as unknown
   instead of inventing a label.

For subscription accounts, the scanner also fetches the on-chain plan account
in batches and returns its mint, owner, status, end time, and metadata URI. The
URI is exposed only as an untrusted string; the API does not fetch it or execute
instructions found there.

## Prepare flow

1. The operator names an exact allowance account.
2. The agent rescans the wallet and explains the consequence:
   `revoke-now` or `cancel-subscription`.
3. The agent asks the operator to confirm the wallet, target, mode, and effect.
4. After confirmation, the agent POSTs only the public wallet address to the
   loopback API.
5. The API rechecks RPC genesis, reads the cluster Clock, refetches the wallet's
   live delegations, and refuses a target that is absent, owned by a different
   delegator, or has no supported next action. An unsupported version can use
   only version-agnostic `revoke-now` for fixed/recurring accounts or an
   elapsed subscription; it cannot use `cancel-subscription`.
6. The API builds exactly one revoke or cancel instruction.
   If a sponsor originally paid the delegation rent, revocation returns that
   rent to the recorded payer rather than redirecting it to the operator.
7. The API sets the owner as fee payer, adds a recent blockhash, compiles the
   unsigned transaction, and simulates it with signature verification disabled
   and a minimum context slot from the Clock snapshot.
8. A simulation error stops the request. Otherwise the unsigned base64
   transaction returns to the operator.
9. The API hashes a normalized transaction intent and creates a five-minute
   HMAC-authenticated token containing the owner, target, network, action, and
   intent hash. Normalization zeroes only the recent blockhash that the Solana
   Actions specification permits a wallet to refresh. Fee payer, account
   ordering, instruction programs, instruction accounts, instruction data, and
   v0 lookup-table data remain authenticated. CLI preparation returns the
   `transactionIntentHash`; the Action response carries the same intent inside
   an authenticated `links.next.href` callback.
10. An external owner-controlled wallet must decode, preview, sign, and send.
11. The operator returns only the public transaction signature. ZeroClaw POSTs
    the same wallet and signature to the preserved callback and follows only a
    callback-supplied **Check again** action while confirmation is pending.

CancelProof cannot complete step 10. It can verify the public result after the
owner completes that external action.

## Cancellation semantics

Fixed and recurring delegations route to `revoke-now`; revocation closes the
delegation account. A subscription has these relevant routing states:

1. with a matching plan, `cancel-subscription` prepares
   `cancelSubscription`, which sets expiry to the earlier of the next billing
   boundary or one second after the inclusive plan end;
2. with a missing or mismatched plan, the same cancel instruction is prepared,
   but deployed v0.4.0 may set expiry immediately;
3. pending before the program-populated `expiresAtTs`: no second action is
   prepared;
4. elapsed at or after `expiresAtTs`: `revoke-now` prepares
   `revokeSubscription`.

After any cancel, the owner must rescan the program-populated expiry. An
existing subscription account while cancellation is pending is expected.
“Account still present” by itself is not proof of failure.

## Receipt proof flow

After the external wallet broadcasts, the operator supplies only the public
signature. ZeroClaw POSTs it with the same public wallet to the preserved
`links.next.href`. The receipt endpoint:

1. authenticates the intent MAC, exact schema, and five-minute expiry, then
   verifies RPC genesis against the authenticated network;
2. requires the callback account to match the authenticated owner;
3. checks the submitted signature through `getSignatureStatuses`;
4. waits for successful `finalized` status;
5. fetches the finalized base64 transaction and compares its normalized
   transaction-intent hash with the prepared hash, allowing only the
   Actions-required recent-blockhash refresh;
6. verifies the action-specific postcondition at a slot no older than the
   finalized transaction:
   - `revoke-now`: the delegation account is absent;
   - `cancel-subscription`: the subscription remains owned by the canonical
     program and delegator, and has a non-zero cancellation expiry;
7. returns success only when finality, normalized intent match, and the correct
   postcondition all pass.

If the transaction is not finalized—or its signature is finalized but the RPC
has not returned transaction bytes—the response remains retryable and carries
a new **Check again** action with the signature already bound. The agent follows
only that returned action rather than rebuilding a URL. Missing bytes are not
misreported as an intent mismatch.

If the transaction finalized but bytes or state do not match, the Action
returns a disabled **Not verified** result with the explorer URL. The wallet
preview remains a separate, defense-in-depth approval boundary.

## Web2 evidence flow

The secondary workflow never logs in to a merchant or bank:

1. subscription facts and evidence paths live under
   `cancelproof/records/`;
2. the daily watcher reports near renewals, stale cancellation requests, and
   possible post-cancellation charges;
3. the supervised SOP verifies evidence and creates a draft packet;
4. an operator approval checkpoint is required;
5. the SOP writes a reviewed local packet marked **not submitted**.

This flow shares the same principle as the Solana flow: prepare evidence and an
actionable artifact, but preserve the user's external authority.

## Reproducibility

The implementation pins:

- Node.js 24+ as the runtime contract;
- exact production versions of `@solana/actions-spec`,
  `@solana/kit`, and `@solana/subscriptions`;
- transitive npm dependencies in `package-lock.json`;
- ZeroClaw `v0.8.3` as the exercised agent runtime.

The checked-in ZeroClaw paths are repository-relative where supported. The
activation helper resolves the checkout root and installs an absolute SOP path
for the local runtime. Helper scripts take Node and ZeroClaw commands from
`PATH` or explicit environment variables.

The submitted architecture contains no fixture signer. A separate local
devnet fixture harness and owner material are git-ignored and outside the
submitted source. They cannot be used as evidence until an external wallet
handoff, signature, broadcast, and receipt are captured.

## Primary references

- [Solana Subscriptions overview](https://solana.com/docs/payments/subscriptions/overview)
- [Recurring delegation revocation](https://solana.com/docs/payments/subscriptions/recurring-delegation)
- [Subscription cancellation and revocation](https://solana.com/docs/payments/subscriptions/subscription-plan)
- [Official Solana subscriptions source](https://github.com/solana-foundation/subscriptions)
- [Official ZeroClaw source](https://github.com/zeroclaw-labs/zeroclaw)
