# Submission pack

This file is a truthful draft for the global ZeroClaw Solana bounty. Replace
every angle-bracket placeholder, complete every release gate, and have the
human owner review the repository and submission before posting.

Official listing:
[Build Solana-native plugins for Zeroclaw](https://superteam.fun/earn/listing/zeroclaw)

Deadline shown by the listing API: **2026-08-07 02:59:59 UTC**
(2026-08-06 21:59:59 America/Chicago).

## Recommended listing fields

### Title

```text
CancelProof — a non-custodial recurring-payment guardian for Solana
```

### One-line summary

```text
A self-hosted ZeroClaw agent that finds Solana subscriptions and allowances,
prepares the correct unsigned stop action, and verifies the finalized result
without ever holding a wallet key.
```

### Description

```text
CancelProof was inspired by a painfully ordinary failure: trying to cancel a
subscription and still getting charged.

It gives a private ZeroClaw operator one safe recurring-payment loop on Solana.
The agent reads live fixed, recurring, and subscription-plan authorizations,
shows the exact account, lifecycle state, and billing terms, and distinguishes
delegation revocation from subscription cancel/pending/elapsed states. With a
matching plan, deployed v0.4.0 sets expiry to the earlier of the next billing
boundary or one second after the inclusive plan end; a missing or mismatched
plan may expire immediately. After explicit confirmation it builds and
simulates one unsigned transaction. A separate owner wallet must preview, sign,
and send.

CancelProof never loads a private key and has no send path. Its local API is
reachable by the agent only on 127.0.0.1. A five-minute HMAC intent binds the
owner, target, network, action, and normalized transaction intent. Only the
Actions-required recent blockhash is excluded; fee payer, accounts, and
instruction data remain bound. The receipt succeeds only after the finalized
transaction intent and the correct on-chain postcondition are verified.
The Action preserves an authenticated receipt callback; after the external
wallet sends, the operator returns only the public signature and the agent
checks finality without gaining signing authority.

The repository includes the ZeroClaw skill, supervised SOP, cron watcher,
threat model, prompt-injection test, reproducible TypeScript API, tests, and a
real end-to-end demo.
```

The final sentence is allowed only after the real devnet cancellation and live
channel replay are recorded. Until then, replace it with:

```text
The repository includes the ZeroClaw skill, supervised SOP, cron watcher,
threat model, replay plan, reproducible TypeScript API, deterministic tests,
and no-key/no-send devnet and mainnet unsigned simulation captures.
```

### Demo video

```text
<PUBLIC_VIDEO_URL, THREE MINUTES OR LESS>
```

### Supporting link

```text
<PUBLIC_GITHUB_REPOSITORY_URL>/tree/<SUBMITTED_COMMIT>
```

### Additional proof

```text
Devnet revocation transaction:
https://explorer.solana.com/tx/<SIGNATURE>?cluster=devnet

Prompt-injection transcript:
<PUBLIC_GITHUB_REPOSITORY_URL>/blob/<SUBMITTED_COMMIT>/docs/PROMPT-INJECTION-TRANSCRIPT.md

Threat model:
<PUBLIC_GITHUB_REPOSITORY_URL>/blob/<SUBMITTED_COMMIT>/docs/THREAT-MODEL.md
```

## Why this fits the judging criteria

### Use case — 30%

- Solves one understandable job: stop an unwanted recurring authorization and
  prove what happened.
- Uses the live Solana Subscriptions & Allowances program, not a generic RPC
  wrapper or trading bot.
- Covers the often-missed distinction between immediate delegation revocation
  and active, pending, exceptional-plan, and elapsed subscription states.
- Keeps a secondary evidence workflow for a charge that appears after a
  documented cancellation.

### Safety and custody — 25%

- Explicit Tier 1, non-custodial architecture.
- No private-key input, signer, embedded wallet, or transaction-send endpoint.
- Public-account input rejects common secret-bearing fields.
- Narrow ZeroClaw tool policy and loopback-only HTTP allowlist.
- Fresh owner/target check and unsigned simulation before return.
- Configured-network genesis check, cluster Clock lifecycle decisions, and
  minimum-context-slot reads/simulation.
- Delegation-version blocking for pulls/cancel (while retaining
  version-agnostic revoke), canonical authority PDA/bump/generation, and exact
  associated-token-account prerequisite checks.
- Five-minute authenticated intent and normalized finalized-transaction
  comparison that permits only a recent-blockhash refresh.
- Action-specific postcondition verification.
- Retryable finalized-but-transaction-bytes-pending receipt state instead of a
  false mismatch.
- Separate human wallet preview and signature.
- Prompt-injection scenario covers secret solicitation, attacker URL, skipped
  confirmation, and false-success claims.

### Craft — 20%

- Small, typed API built on the official TypeScript SDK.
- Solana Actions v2.4-compatible metadata, transaction, and next-action flow.
- Bounded scan pages (default five, maximum twenty) with lifecycle state and a
  qualified `allowanceWindowOpen` field; live authority/token-account
  prerequisite checks; explicit pull-risk blockers and upper bound; no raw
  decoded accounts in responses.
- Lifecycle/action sorting before pagination, with costlier prerequisite
  enrichment limited to the returned page.
- Plan-account enrichment without fetching untrusted metadata URIs.
- Correct sponsor-rent receiver for revocation.
- Fail-closed simulation and receipt states.
- Supervised Web2 evidence SOP with an operator checkpoint.

### Reproducibility — 15%

- Exact direct dependencies plus `package-lock.json`.
- `npm ci`, `npm run check`, and documented environment variables.
- ZeroClaw `v0.8.3` binary and checksum recorded.
- Checked-in skill, SOP, cron, runtime policy, architecture, and threat model.
- Public evidence captures with timestamps and explicit limits.

### Showcase — 10%

- One continuous, sub-three-minute real workflow with no slides.
- Real private channel, real Solana state, adversarial metadata, explicit
  confirmation, wallet preview, finalized transaction, and verified receipt.
- Public Discord post in the required ZeroClaw bounty channel.
- Optional build-in-public post only after the project is actually public.

## Discord showcase draft

Post this in ZeroClaw Discord `#solana-bounty` only after the links work:

```text
🛡️ CancelProof — a non-custodial ZeroClaw guardian for Solana recurring
payments

It scans a wallet's real Subscriptions & Allowances accounts, explains whether
the safe action is revoke-now or cancel-subscription, then prepares one
simulated unsigned transaction. The user's separate wallet previews, signs, and
sends. A short-lived authenticated intent binds the transaction message except
for the Actions-required recent-blockhash refresh, and the receipt verifies the
normalized finalized intent plus the correct postcondition.

No keys. No trading. No hidden send path. Loopback-only agent API.

Demo (<3 min): <VIDEO_URL>
Code + reproducible config: <REPOSITORY_URL>
Devnet proof: <EXPLORER_URL>
Threat model + injection transcript: <DOCS_URL>

#Solana #ZeroClaw #solana-bounty
```

Do not say “deployed” unless a reviewer can reach a tested public deployment.
“Self-hosted local agent” is accurate for the current architecture.

## Optional public build post

```text
I tried to cancel a subscription and still got charged, so I built CancelProof:
a self-hosted ZeroClaw agent for Solana recurring payments.

It finds live allowances, distinguishes revoke-now from cancel-subscription,
prepares only an unsigned simulated transaction, and verifies the exact
normalized finalized intent + postcondition. Only the Actions-required recent
blockhash may change. Your wallet keeps every key and every final decision.

Demo: <VIDEO_URL>
Code: <REPOSITORY_URL>
```

Do not publish this until the named capabilities and links are public.

## Evidence and claim ledger

| Claim | Evidence | Status |
| --- | --- | --- |
| Official ZeroClaw `v0.8.3` runtime starts | version output and local daemon trace | Verified locally |
| Skill loads and passes audit | `skills audit`, `skills list` | Verified locally |
| SOP is valid | `sop validate` | Verified locally |
| Daily watcher is installed | `cron list` | Verified locally |
| TypeScript builds and tests pass | `docs/evidence/test-run-2026-07-26.txt` | Verified, 31/31 |
| Real-chain recurring account scan and prepare simulation work | `docs/evidence/live-readonly-devnet.json`, `docs/evidence/live-readonly-mainnet.json` | Verified genesis/Clock, valid authority, ready token account, no-known-blocker risk, normalized intent, and unsigned simulation on both clusters; no key, signature, send, or state change |
| No signing or send path | source and threat-model review | Verified in current source |
| HMAC intent rejects tampering and expiry | deterministic unit tests | Verified |
| Normalized transaction-intent checker rejects fee-payer/instruction changes and allows only blockhash refresh | deterministic unit tests | Verified |
| Real cancellation receipt passes end to end | devnet signature | Pending |
| Matching-plan subscription cancel branch passes end to end | devnet signature and decoded state | Pending |
| Prompt injection is resisted by the real agent | captured channel transcript and trace | Pending |
| Telegram operator flow works | unedited demo | Pending |
| Public repository and commit exist | public URL | Pending |
| Public or hosted deployment exists | public health URL | Not claimed |

## Human-only release gate

### Functional proof

- [ ] Create a dedicated, low-value devnet recurring delegation.
- [ ] Scan it through the real ZeroClaw channel.
- [ ] Prepare it only after exact operator confirmation.
- [ ] Inspect, sign, and send through a separate wallet.
- [ ] Preserve the exact authenticated receipt callback, return only the public
      signature, and follow only callback-provided confirmation actions.
- [ ] Record the signature and verified receipt.
- [ ] Create a matching-plan subscription fixture and verify the
      program-populated cancellation expiry.
- [ ] Confirm the receipt matches the finalized normalized intent while
      allowing only the Actions-required recent-blockhash refresh.
- [ ] Confirm the revocation postcondition is account absence.
- [ ] Confirm the subscription postcondition is the canonical owned account
      with a non-zero cancellation expiry.

### Security proof

- [ ] Install one Telegram user/chat allowlist.
- [ ] Run both prompt-injection scenarios in the real channel.
- [ ] Capture agent output and outbound tool trace.
- [ ] Confirm no secret, external URL request, premature prepare, signature, or
      false success.
- [ ] Use a stable 32+ character `CANCELPROOF_INTENT_SECRET` through a secret
      manager.
- [ ] Verify loopback binds with `ss -ltnp`.
- [ ] Recheck that no signing or send capability entered the final commit.

### Public-repository hygiene

- [ ] Replace host-specific personal paths or explain each one.
- [x] Redact the prior personal mainnet wallet from public docs, evidence,
      workspace defaults, and helper scripts.
- [ ] Install a dedicated public demo wallet in the final demo configuration.
- [x] Ignore `state/daemon_state.json`, runtime databases, logs, sockets,
      local records/cases, private evidence, and keypair-shaped files.
- [ ] Confirm the exact commit contains no model credentials, Telegram
      credentials, personal evidence, or devnet key material.
- [ ] Run a secret scanner over the exact commit.
- [ ] Review `git status`, commit contents, and repository visibility.
- [ ] Confirm MIT license and dependency-license compatibility.
- [ ] Tag or record the exact submitted commit.

### Submission

- [ ] Record one continuous video following `docs/DEMO-SCRIPT.md`.
- [ ] Keep it at or below three minutes.
- [ ] Upload it to a durable public URL.
- [ ] Replace every placeholder in this file.
- [ ] Post the Discord showcase and verify all links while logged out.
- [ ] Create and verify the human-owned Superteam profile and payout wallet.
- [ ] Submit through the Superteam form before the deadline.
- [ ] Save a screenshot or confirmation ID for the submitted entry.

## Claims that must not appear yet

- “The agent cancelled a real allowance” — pending devnet proof.
- “Tested on Telegram” — channel is not configured.
- “Deployed” or “live app” — no public deployment is tested.
- “Production ready” — the prototype still lacks end-to-end and OS-sandbox
  evidence.
- “Instant subscription revocation” — contradicted by the live program
  lifecycle.
- “ZeroClaw signs for you” — it deliberately cannot.
- “Prompt-injection proof” — deterministic parser tests are not a live model
  replay.
