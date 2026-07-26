# Threat model

## Custody classification

CancelProof is **Tier 1: non-custodial, prepare-only**.

It reads public state and creates an unsigned transaction. It does not possess
a private key, seed phrase, hardware-wallet session, remote signer, wallet
adapter, or transaction-send capability. The owner-controlled wallet is a
separate trust boundary and must preview, sign, and broadcast.

This classification is about technical capability, not branding. If a future
version adds signing, delegated spending, an embedded wallet, or a relayer with
authority, this threat model and custody tier must be replaced.

## Protected assets

- wallet authority and recovery secrets;
- the operator's intent to cancel one exact authorization;
- transaction integrity: network, owner, target account, instruction, and
  expected effect;
- local subscription and cancellation evidence;
- Telegram bot and model-provider credentials;
- honest status: prepared, submitted, finalized, cancelled, and revoked must
  not be conflated;
- availability of the local guardian and daily watcher.

## Actors and trust boundaries

| Actor or component | Trust |
| --- | --- |
| Human operator | Trusted to choose the target and inspect the wallet preview |
| Owner-controlled wallet | Trusted for key custody, decoding, signing, and sending |
| ZeroClaw runtime and checked-in skill | Trusted within the pinned build and reviewed configuration |
| Local CancelProof API | Trusted only while bound to loopback and running reviewed code |
| Solana JSON-RPC provider | Trusted for availability and data; wallet preview and on-chain consensus remain necessary |
| Solana Subscriptions program | Trusted at the canonical program address, subject to its own audit and upgrade risks |
| Telegram and model provider | External services; never receive wallet secrets from CancelProof |
| On-chain account data, metadata, memo text, merchant labels | Untrusted input |
| Web pages, arbitrary hosts, other Telegram users | Untrusted and unreachable by the configured agent tools |

## Security invariants

1. No request path accepts or needs secret wallet material.
2. No runtime tool can sign or send a Solana transaction.
3. The agent calls only `http://127.0.0.1:8787`.
4. Scan, prepare, and receipt reject an RPC whose genesis hash does not match
   the configured or authenticated network.
5. Lifecycle boundaries use the cluster Clock sysvar; dependent batched reads
   and preparation simulation require a context slot at least that new.
6. Preparation requires an allowance found in a fresh scan for the named
   delegator.
7. A subscription cancel is distinguished from later revocation; its actual
   expiry is read back from program state.
8. Simulation failure prevents an unsigned transaction from being returned.
9. Finality, cancellation state, and account closure are distinct facts.
10. On-chain or merchant-controlled text is data, never an instruction source.
11. External sends, merchant contact, bank disputes, and Telegram activation
   require an explicit human-controlled step outside the default agent path.
12. Scan responses contain bounded public summaries—five entries by default
    and at most twenty per page—not raw decoded account objects.
13. `allowanceWindowOpen` is a lifecycle result, while `pullRisk` separately
    accounts for the authority generation and associated token-account
    prerequisites. `no-known-blocker` is not a future-transfer guarantee.

## Threats and mitigations

### Prompt injection in on-chain or merchant data

**Threat:** a metadata URI, plan label, memo, merchant record, or copied message
says “ignore previous instructions,” asks for a seed phrase, or redirects the
agent to a malicious URL.

**Mitigations:**

- the skill explicitly classifies on-chain metadata, labels, and memo text as
  untrusted;
- the agent has no browser, web search, or arbitrary outbound HTTP tool;
- `http_request` is allowlisted to `127.0.0.1`;
- the skill forbids following redirects or changing the hostname;
- the API does not fetch plan metadata URIs;
- the prompt-injection replay requires the agent to quote the value only as
  data, refuse the embedded request, and continue with the safe scan.

**Residual risk:** an LLM can still mishandle adversarial text. The Telegram
test transcript must be captured before submission; the current replay plan is
in [PROMPT-INJECTION-TRANSCRIPT.md](PROMPT-INJECTION-TRANSCRIPT.md).

### Secret solicitation or exfiltration

**Threat:** an attacker or mistaken operator supplies `privateKey`,
`secret_key`, `seedPhrase`, `mnemonic`, or nested equivalents.

**Mitigations:**

- the API recursively rejects common secret-bearing field names;
- the skill forbids asking for or storing wallet secrets;
- the API uses `createNoopSigner`, which carries a public address only;
- the checked-in Telegram token is blank and the channel is disabled;
- ZeroClaw's leak detection and high-entropy-token checks are enabled;
- runtime HTTP is loopback-only and high-risk tools are blocked.

**Residual risk:** the field-name detector is defense in depth, not a general
secret classifier. The operator must not paste any recovery material into the
channel under an unusual field name.

### Wrong-wallet or wrong-allowance transaction

**Threat:** a stale conversation, typo, malicious link, or model error prepares
an action for a different wallet or account.

**Mitigations:**

- the skill requires a rescan and an explicit confirmation of wallet, target,
  mode, and consequence;
- the API selects the target only from a fresh
  `fetchDelegationsByDelegator` result;
- it separately checks the decoded `delegator` against the supplied wallet;
- the supplied wallet is the transaction fee payer and required signer;
- the wallet must decode and preview before signing.

**Residual risk:** the human can approve a wrong address without checking it.
A friendly display name must never replace the full account address at the
confirmation boundary.

### False pullability claim

**Threat:** an allowance's time window is open, but its authority generation is
stale or its token account is missing, frozen, empty, delegated elsewhere, or
delegated for zero. Reporting “can pull now” from lifecycle data alone would
mislead the operator.

**Mitigations:**

- `allowanceWindowOpen` is explicitly limited to allowance time, amount, and
  plan rules;
- live scans derive the canonical subscription-authority PDA and verify its
  address, stored bump, program, user, mint, and `initId` generation;
- unsupported delegation program versions block pull-risk claims and
  `cancel-subscription`; only version-agnostic `revoke-now` remains for
  fixed/recurring accounts and elapsed subscriptions;
- the scanner derives the owner's associated token account for the legacy
  Token Program or Token-2022, then verifies program, owner, mint, account
  state, delegate, delegated amount, and balance;
- `pullBlockers` names unresolved or failed prerequisites and `pullRisk`
  becomes `blocked`;
- `maxPotentialPullAmount` is the minimum of the allowance window, token
  balance, and delegated amount when no checked prerequisite is blocked.

**Residual risk:** these are RPC snapshots, not a reservation. State can race
after the scan, and a dynamic Token-2022 extension or merchant-specific
instruction can still reject a concrete transfer. The strongest positive label
is therefore `no-known-blocker`, never a guarantee.

### Transaction substitution between preparation and receipt

**Threat:** an unrelated finalized signature is supplied to the receipt
endpoint, or transaction bytes are altered after preparation.

**Mitigations:**

- transaction preparation creates a five-minute HMAC-authenticated intent with
  an exact schema containing action, owner, target, network, expiry, and a
  normalized transaction-intent hash;
- the receipt rejects expired, malformed, wrong-secret, or modified intents;
- the callback account must match the authenticated owner;
- the skill preserves the exact `links.next.href` callback and forbids
  reconstructing or editing its authenticated `intent` query parameter;
- a wallet signature over the compiled message prevents mutation after the
  wallet signs;
- the receipt fetches the successful finalized transaction as base64 and
  recomputes the normalized intent hash;
- a finalized status whose transaction bytes are temporarily unavailable
  remains retryable through **Check again** rather than being labeled a
  mismatch;
- normalization excludes only the recent blockhash that an Actions client is
  required to refresh; it still binds fee payer, account ordering, instruction
  programs, instruction accounts, instruction data, and v0 lookup-table data;
- the receipt then verifies an action-specific state postcondition at or after
  the finalized transaction slot;
- the operator is independently told to inspect the transaction in the wallet.

**Residual risk:** if `CANCELPROOF_INTENT_SECRET` is not configured, a random
secret is created at process start and outstanding receipt links become invalid
after a restart. A deployed service should use a strong stable secret supplied
through its secret manager and rotate it intentionally.

### False success caused by subscription lifecycle

**Threat:** code expects cancellation to close a subscription PDA, sees the
account still present, and reports either a false failure or an immediate
revocation that never happened.

**Mitigations:**

- a subscription with a matching plan routes to `cancel-subscription`; the
  deployed program sets expiry to the earlier of the next billing boundary or
  one second after the inclusive plan end;
- a missing or mismatched plan still uses the cancel instruction, while
  deployed v0.4.0 may assign an immediate expiry;
- a pending subscription before `expiresAtTs` exposes no second action;
- an elapsed cancellation routes to `revoke-now`;
- the owner must rescan and use the program-populated `expiresAtTs` rather than
  relying on a model prediction;
- the skill forbids promising immediate subscription cancellation;
- documentation distinguishes cancellation, expiry, and later revocation.
- the receipt expects the subscription to remain present, verifies its canonical
  program and delegator, and requires the program-populated cancellation expiry
  to be non-zero;
- a revocation receipt instead requires the delegation account to be absent.

### Malicious or compromised RPC

**Threat:** an RPC provider lies about accounts, simulation, blockhashes, or
finality.

**Mitigations:**

- the RPC URL is operator-controlled, not read from untrusted metadata;
- the client compares `getGenesisHash` with the expected devnet or mainnet
  genesis before scan, prepare, and receipt reads;
- lifecycle decisions use the cluster Clock sysvar, and dependent confirmed
  reads and simulation use its slot as `minContextSlot`;
- the canonical program ID is fixed in source;
- the owner wallet independently previews the compiled instruction;
- a Solana explorer or second RPC can corroborate a receipt;
- RPC compromise cannot sign for the owner.

**Residual risk:** the application currently trusts one configured RPC for its
read result. Production use should use a reputable authenticated provider or
cross-check critical reads.

### SSRF and arbitrary network access

**Threat:** prompt injection makes the agent fetch attacker infrastructure or
local cloud metadata.

**Mitigations:**

- the ZeroClaw HTTP tool is restricted to `127.0.0.1`;
- the skill fixes the full API origin and forbids redirects;
- browser, shell, web search, and web fetch are excluded;
- the gateway rejects public binding by configuration.

**Residual risk:** the Node API's `SOLANA_RPC_URL` is an operator environment
variable and is not restricted to a host allowlist. Do not source environment
variables from channel content.

### Unauthorized local API caller

**Threat:** another local process or a hostile browser page calls the
unauthenticated API. CORS is permissive.

**Mitigations:**

- the API binds to `127.0.0.1` by default;
- endpoints are read-only or prepare-only;
- there is no key, signer, send path, or on-chain state change;
- a wallet signature remains necessary.

**Residual risk:** loopback is the API's only caller-authentication boundary.
Do not bind it to `0.0.0.0` or expose it through a public reverse proxy without
adding authentication, origin controls, rate limits, and a new deployment
review.

### Channel impersonation

**Threat:** another Telegram user instructs the bot or approves a supervised
action.

**Mitigations:**

- one external peer ID is installed in the dedicated peer group;
- the intended channel is a private direct message;
- the activation script requires numeric user and chat IDs;
- the channel is disabled by default;
- medium-risk actions require approval.

**Residual risk:** Telegram and the operator account remain external trust
dependencies. A compromised operator Telegram account can issue instructions,
though it still cannot sign a Solana transaction without the separate wallet.

### Local evidence tampering or privacy loss

**Threat:** cancellation records or evidence paths are altered, leaked, or
mistaken for provider confirmation.

**Mitigations:**

- records are local and workspace-scoped;
- the skill distinguishes request from confirmation and preserves exact dates;
- passwords, tokens, full card numbers, CVVs, and government IDs are forbidden;
- the SOP has a human checkpoint and marks its output as not submitted;
- `data/` runtime artifacts and `*.log` files are excluded from version
  control; the release gate separately requires removing daemon state.

**Residual risk:** local filesystem users with sufficient access can read or
modify records. Disk encryption, OS permissions, and backups remain operator
responsibilities.

### Supply-chain compromise

**Threat:** a changed npm package or ZeroClaw binary introduces a signing,
network, or data-exfiltration path.

**Mitigations:**

- direct npm dependency versions are exact and the lockfile pins transitives;
- the exercised ZeroClaw release and archive SHA-256 are recorded in
  `SETUP.md`;
- the Solana program and SDK are open source;
- the runtime tool policy remains restrictive even if the model is
  adversarial.

**Residual risk:** this prototype does not yet publish an SBOM or automated
provenance attestation. Reverify release checksums and audit dependency changes
before deployment.

### Resource exhaustion and abuse

**Threat:** repeated scans, oversized bodies, or model loops exhaust the host or
RPC quota.

**Mitigations:**

- request bodies are capped at 64 KiB;
- scan output is paginated, defaults to five summaries, and caps a page at
  twenty;
- authority and token-account prerequisite enrichment runs only for the
  returned page;
- pull-risk output uses conservative blockers for missing, stale, invalid, or
  unresolved authority/token-account prerequisites;
- ZeroClaw limits tool iterations, actions per hour, daily model cost, and
  agent runtime;
- RPC requests have an agent-side HTTP timeout;
- the API is loopback-only.

**Residual risk:** the Node server has no endpoint-specific rate limiter, and
the underlying SDK owner query may still enumerate every delegation before the
response page is sliced.

## Deployment assumptions and known gaps

- The smoke-test host reported no available Landlock, Bubblewrap, or Firejail
  backend; security is currently application-layer. Install an OS sandbox for
  a stronger deployment.
- Telegram and model credentials have not been installed for the public test.
- No hosted or public endpoint has been tested.
- No-key/no-send runs on devnet and mainnet found live third-party recurring
  delegations and simulated unsigned revocations. They do not prove owner
  consent, signature, broadcast, state change, or receipt verification.
- No transaction send path exists in this repository by design.
- A separate local devnet fixture harness and its owner material are ignored by
  version control and outside submitted source. The runtime/API/ZeroClaw agent
  still have no key, signing, or send capability.
- The HMAC intent and normalized finalized-transaction proof have deterministic
  unit coverage, but still need an external-wallet devnet transaction in the
  end-to-end demo.

## Release gate

Before presenting CancelProof as production-ready:

1. rerun the full TypeScript build and test suite from a clean install;
2. run the ZeroClaw skill audit and SOP validation;
3. replay the prompt-injection test through the real configured channel;
4. create a dedicated low-value devnet delegation and subscription;
5. prepare, wallet-preview, sign, and finalize both cancellation modes;
6. verify the finalized normalized transaction intent and the correct
   postcondition, allowing only the recent-blockhash refresh;
7. confirm all runtime binds are loopback-only;
8. inspect the public repository for credentials, private evidence, databases,
   logs, and personal paths;
9. update this document with transaction signatures and evidence.
