# CancelProof

CancelProof is a self-hosted, non-custodial ZeroClaw guardian for recurring
payments. It reads a wallet's live Solana Subscriptions & Allowances accounts,
classifies allowance windows and checked pull-risk prerequisites, and prepares
the cancellation or revocation transaction for the user's own wallet to review,
sign, and send.

It also keeps a local Web2 subscription ledger, runs a daily renewal audit, and
can assemble a factual post-cancellation-charge packet without contacting a
merchant or bank.

> **Prototype status:** the local API, ZeroClaw skill, SOP, cron binding, and
> daemon startup have been exercised. No Telegram channel, hosted deployment,
> public demo, or real cancellation is claimed. No-key/no-send runs on devnet
> and mainnet found live recurring allowances and simulated unsigned revocation
> transactions. Wallet handoff, signing, broadcast, and finalized receipt proof
> still require an operator-controlled test account.

## The important cancellation distinction

CancelProof never treats every recurring payment as the same operation:

| On-chain authorization state | Prepared action | Effect |
| --- | --- | --- |
| Fixed delegation | `revoke-now` | Closes the delegation and stops future pulls |
| Recurring delegation | `revoke-now` | Closes the delegation and stops future pulls |
| Subscription with a matching plan | `cancel-subscription` | Sets expiry to the earlier of the next billing boundary or one second after the inclusive plan end |
| Missing or mismatched plan | `cancel-subscription` | Sends the cancel instruction; deployed v0.4.0 may set expiry immediately |
| Subscription cancellation pending | none | Waits for the recorded `expiresAtTs`; a second cancel is not prepared |
| Recorded subscription expiry elapsed | `revoke-now` | Closes the already-cancelled subscription account |

These rows reflect live-program lifecycle rather than UI preference. The
official Solana flow separates `cancelSubscription` from a later
`revokeSubscription`. After any cancel, the owner must rescan and wait until
the program-populated `expiresAtTs` is reached before revoking.

## Safety boundary

CancelProof is deliberately a Tier 1, prepare-only agent:

- it accepts public wallet addresses, never private keys or seed phrases;
- ZeroClaw can call only a loopback HTTP API on `127.0.0.1`;
- the API verifies that the target allowance belongs to the supplied wallet;
- each scan, prepare, and receipt operation rejects an RPC whose genesis hash
  does not match the configured `devnet` or `mainnet` network;
- lifecycle decisions use the cluster Clock sysvar, and downstream batched
  reads and simulation require a context slot at least as new as that Clock
  snapshot;
- scan responses are paginated, default to five entries, and accept at most
  twenty entries per page;
- summaries expose lifecycle state and `allowanceWindowOpen`, which evaluates
  only program time, amount, and plan rules—not pullability by itself;
- unsupported delegation versions block pull-risk claims and subscription
  cancellation; version-agnostic `revoke-now` remains available for fixed and
  recurring accounts and elapsed subscriptions;
- live scans also report `pullRisk`, `pullBlockers`, authority/token-account
  status, and `maxPotentialPullAmount` after checking the authority generation,
  associated token account, delegate, delegated amount, balance, and account
  state; `no-known-blocker` is a current snapshot, not a guarantee that a
  future transfer or dynamic Token-2022 hook will succeed;
- API responses never expose raw decoded accounts;
- it simulates the unsigned transaction and fails closed on simulation error;
- a five-minute HMAC-authenticated intent binds the action, owner, target,
  network, and a normalized transaction-intent hash;
- that hash excludes only the recent blockhash that an Actions client is
  required to refresh; fee payer, account ordering, instruction programs,
  instruction accounts, and instruction data remain bound;
- it has no transaction signing or sending code path;
- the human's wallet remains the final preview, signature, and send boundary;
- high-risk tools, shell access, browsing, arbitrary outbound HTTP, and
  sub-agent delegation are disabled in the runtime profile;
- cancellation success is not inferred from an agent message;
- the receipt fetches the finalized transaction, compares its normalized
  transaction intent with the prepared intent, and verifies an action-specific
  postcondition.

The full security analysis and residual risks are
in [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

## How it works

```text
private operator
      |
      v
ZeroClaw agent + CancelProof skill
      |  only http://127.0.0.1:8787
      v
local TypeScript API --------------------> Solana JSON-RPC
      |                                      |
      | unsigned, simulated transaction      | public state only
      v                                      v
operator's wallet ----------------------> Subscriptions program
         preview + human signature          De1eg...vR44
```

The Solana API exposes:

- `GET /health`
- `GET /api/wallet/:wallet/allowances`
- `GET /api/actions/cancel/:allowance`
- `POST /api/actions/cancel/:allowance`
- `POST /api/actions/receipt?intent=<authenticated-token>`
- `GET /actions.json`

Wallet scans accept `?limit=1..20&offset=<non-negative integer>`. The response
includes `count`, `returnedCount`, `offset`, `nextOffset`, and `truncated`.
Results sort by allowance lifecycle, actionability, and address before
pagination. Costlier authority/token-account enrichment runs only for the
returned page. The API returns only the public summary schema, not SDK account
objects or raw decoded bytes.

The same operations are available through the CLI:

```text
scan --wallet <address>
prepare --wallet <address> --allowance <address>
receipt --wallet <address> --allowance <address> --signature <signature>
        --action <revoke-now|cancel-subscription>
        --message-hash <sha256>
serve
```

## Reproduce the local API

Requirements:

- Node.js 24 or newer
- npm
- access to a Solana JSON-RPC endpoint

```bash
git clone --branch cancelproof --single-branch \
  https://github.com/jackvansickle1/jackgpt-market-desk.git \
  cancelproof-zeroclaw
cd cancelproof-zeroclaw
npm ci
npm run check

export CANCELPROOF_HOST=127.0.0.1
export CANCELPROOF_PORT=8787
export CANCELPROOF_NETWORK=mainnet
export SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
export CANCELPROOF_INTENT_SECRET='<AT_LEAST_32_RANDOM_CHARACTERS>'
npm run serve
```

In another terminal:

```bash
curl -fsS http://127.0.0.1:8787/health
curl -fsS \
  "http://127.0.0.1:8787/api/wallet/${CANCELPROOF_WALLET}/allowances"
```

The checked-in `.env.example` defaults to devnet. Public RPC endpoints are
adequate for reproduction but may rate-limit sustained use.

To prepare a real action, choose an allowance address returned by the scan:

```bash
curl -fsS -X POST \
  -H 'content-type: application/json' \
  --data '{"account":"<PUBLIC_WALLET_ADDRESS>"}' \
  http://127.0.0.1:8787/api/actions/cancel/<ALLOWANCE_ADDRESS>
```

The response is an unsigned Solana Action transaction plus an authenticated
`links.next.href` receipt callback. Preserve the exact callback; never rebuild
or edit its `intent` parameter. CancelProof does not provide a
`sendTransaction` endpoint. Inspect the transaction in a compatible wallet and
sign only if the wallet, network, target account, instruction, and consequence
match what you intended. Return only the public signature to ZeroClaw; it POSTs
that signature and the same public wallet to the preserved callback. If it is
still confirming—or finalized while the RPC is still loading transaction
bytes—follow only the returned **Check again** action.

The CLI `prepare` result includes `transactionIntentHash`, so a manual
CLI-to-wallet workflow can pass the same normalized hash to `receipt` without
reconstructing it.

The intent secret authenticates receipt callbacks and should be stable for the
life of a deployed server. If it is omitted, CancelProof generates a new random
secret at process start, which is safe for an isolated demo but invalidates
outstanding receipt links after a restart.

## Reproduce read-only real-chain evidence

This command enumerates live recurring-delegation accounts owned by the
canonical program, safely decodes candidates, selects a started and unexpired
account whose owner has enough SOL for the simulated fee payer, then runs the
real `scanWallet` and `prepareCancellation` paths:

```bash
npm run demo:live-readonly
```

It defaults to devnet. Mainnet is selectable without changing code:

```bash
CANCELPROOF_EVIDENCE_NETWORK=mainnet \
  npm run demo:live-readonly
```

Optional controls are:

- `CANCELPROOF_EVIDENCE_RPC_URL`
- `CANCELPROOF_EVIDENCE_MIN_OWNER_LAMPORTS`
- `CANCELPROOF_EVIDENCE_MAX_CANDIDATES`
- `CANCELPROOF_EVIDENCE_OUT`

The script loads no key or secret-bearing signer and never invokes a
transaction-send method. `prepareCancellation` builds an unsigned transaction
and calls `simulateTransaction`; simulation does not persist chain state. The
public JSON
omits the RPC endpoint and unsigned transaction while retaining the public
wallet, target, amount, expiry, normalized transaction-intent hash, simulation
result, and Explorer links.

Successful public-RPC runs are preserved in
[docs/evidence/live-readonly-devnet.json](docs/evidence/live-readonly-devnet.json)
and
[docs/evidence/live-readonly-mainnet.json](docs/evidence/live-readonly-mainnet.json).
Both captured runs verified cluster genesis and Clock, enumerated live recurring
accounts, selected time-eligible candidates, and ran the production scan path.
Each recorded a valid authority, ready token account, `no-known-blocker` pull
risk, base-unit upper bound, normalized intent hash, and successful unsigned
`revoke-now` simulation. The JSON records observed counts and slots, which
naturally change as chain state changes. This is real-chain
prepare/simulation evidence—not evidence that a transaction was signed, sent,
or revoked. The selected wallets and targets are third-party public addresses
retained only so reviewers can independently inspect the evidence; no user
wallet or private material is included.

A separate local devnet fixture harness and its owner material are intentionally
git-ignored. They are outside the submitted source and have not been used to
claim a signed transaction or end-to-end cancellation.

## Run with ZeroClaw

The reference runtime is the official ZeroClaw `v0.8.3` release. The exact
host-specific setup and verification commands are in [SETUP.md](SETUP.md).
Before using it on another machine:

1. install dependencies and run `npm run check`;
2. set a public wallet in `CANCELPROOF_WALLET` and the agent workspace;
3. create a private Telegram bot and install one sender and chat ID;
4. authenticate through ZeroClaw's provider login without importing an
   existing Codex credential;
5. keep the gateway and CancelProof API bound to loopback;
6. run the skill audit, SOP validation, tests, and foreground smoke test.

`config.toml` ships with Telegram disabled and a blank bot token. Channel
activation and the separate model-provider login have not been run in the
public test record; `activate.sh` deliberately does not read or import an
existing Codex credential.

## Evidence captured so far

On 2026-07-25 (America/Chicago):

- official ZeroClaw binary reported `zeroclaw 0.8.3`;
- `sop validate` passed the four-step `post-cancel-charge` SOP;
- `skills audit` passed, and `skills list --agent cancelproof` loaded the
  CancelProof skill;
- `cron list` loaded the 08:00 America/Chicago renewal watcher;
- a foreground daemon smoke test started the local gateway, durable SOP store,
  and cron scheduler, then shut down cleanly;
- the TypeScript HTTP service returned a healthy non-custodial mainnet status;
- `npm run check` completed the TypeScript build and all 31 unit tests,
  including HMAC tampering, expiry, exact-schema, secret-field rejection,
  RPC-network validation, lifecycle/pull-risk routing, and normalized
  transaction-intent checks; it also typechecked the read-only live-chain
  evidence script;
- the read-only evidence runner enumerated live mainnet recurring accounts,
  selected a time-eligible candidate, and successfully simulated the production
  unsigned revocation path against a public third-party allowance without
  loading a key or changing state.

The captured build/test output is in
[docs/evidence/test-run-2026-07-26.txt](docs/evidence/test-run-2026-07-26.txt).
The ZeroClaw validation record is in
[docs/evidence/zeroclaw-validation-2026-07-26.txt](docs/evidence/zeroclaw-validation-2026-07-26.txt).
Test commands should be rerun immediately before recording the demo and
submission; see [docs/SUBMISSION.md](docs/SUBMISSION.md).

## Repository map

```text
src/                         Solana reader, transaction builder, Action API
test/                        deterministic unit tests
demo/live-readonly-evidence.ts  no-key live-chain scan + simulation evidence
shared/skills/cancelproof/   ZeroClaw skill and prompt-safety rules
data/sops/                   supervised post-cancel-charge SOP
config.toml                  narrow ZeroClaw runtime profile
docs/                        architecture, threat model, demo, submission pack
```

## Primary references

- [Solana Subscriptions & Allowances overview](https://solana.com/docs/payments/subscriptions/overview)
- [Recurring delegation revocation](https://solana.com/docs/payments/subscriptions/recurring-delegation)
- [Subscription cancellation and revocation](https://solana.com/docs/payments/subscriptions/subscription-plan)
- [Solana program and SDK source](https://github.com/solana-foundation/subscriptions)
- [Official ZeroClaw repository](https://github.com/zeroclaw-labs/zeroclaw)
- [ZeroClaw Solana bounty](https://superteam.fun/earn/listing/zeroclaw)

## License

MIT. See [LICENSE](LICENSE).
