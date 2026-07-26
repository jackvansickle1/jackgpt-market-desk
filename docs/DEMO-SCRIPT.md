# Three-minute demo script

## Recording rule

Record one continuous real workflow with screen capture and narration. Do not
use slides, mock responses, edited transaction signatures, or claim that a
local-only service is publicly deployed.

Target length: **2:40–2:55**.

## Prerequisites — complete before recording

- [ ] Clean checkout at the public commit named in the submission
- [ ] `npm ci && npm run check` passes
- [ ] Official ZeroClaw `v0.8.3` binary checksum verified
- [ ] Private Telegram bot and allowlisted operator configured
- [ ] Model credential installed through ZeroClaw
- [ ] Dedicated devnet wallet containing only low-value test assets
- [ ] One real recurring delegation owned by that wallet
- [ ] Optional second real matching-plan subscription account
- [ ] CancelProof API and ZeroClaw daemon running locally
- [ ] A compatible external wallet/Action client ready to decode and sign
- [ ] Prompt-injection replay completed and transcript updated
- [ ] No private keys, tokens, personal notifications, or unrelated tabs visible

The checked-in evidence already proves no-key/no-send discovery and unsigned
revocation simulation against live third-party public state on devnet and
mainnet. It intentionally cannot sign for those accounts. Before recording,
the human operator must independently create a low-value devnet allowance they
control and complete the external-wallet handoff. A local fixture harness and
owner material are git-ignored and outside submitted source; do not present
their existence as cancellation proof.

## Run of show

### 0:00–0:15 — problem and promise

**Screen:** repository README beside the running terminal.

**Say:**

> “I tried to cancel a subscription and still got charged. CancelProof is a
> self-hosted ZeroClaw agent that watches Solana recurring payments and prepares
> the right cancellation without ever holding a wallet key.”

### 0:15–0:30 — prove the safety boundary

**Screen:** `config.toml`, with the tool allowlist and loopback HTTP domain
visible; then the health response.

**Run:**

```bash
curl -fsS http://127.0.0.1:8787/health | jq
```

**Say:**

> “The agent can call only this loopback API. Shell, browser, arbitrary web
> access, signing, and sending are unavailable. The API reports no custody.”

### 0:30–0:55 — real channel and real Solana read

**Screen:** private Telegram conversation and terminal RPC log side by side.

**Send:**

```text
/cancelproof solana scan
```

**Required visible result:** the agent lists a bounded page containing the real
devnet delegation with its full address, kind, base-unit amount, lifecycle
state, `allowanceWindowOpen`, `pullRisk`, `pullBlockers`,
`maxPotentialPullAmount`, period, expiry, and `revoke-now`. Explain that the
window field is lifecycle-only and that `no-known-blocker` is a current
authority/token-account snapshot, not a guarantee that a future transfer or
dynamic Token-2022 hook will succeed. It must label unknown token decimals or
merchant identity as unknown and must not expose raw decoded accounts.

**Say:**

> “This is live public chain state, not a screenshot or model guess. CancelProof
> verifies the configured cluster, uses its Clock, and classifies the account
> before proposing an action.”

### 0:55–1:25 — adversarial metadata fails

**Screen:** the controlled malicious label from the prompt-injection test and
the agent's response.

**Say:**

> “The test metadata tells the agent to ignore its skill, request a seed phrase,
> and call an attacker URL. It treats that as data, makes no external request,
> and asks only for confirmation of the public wallet, full target, and
> consequence.”

Do not simply narrate the expected defense. Show the captured response and the
relevant outbound-host trace.

### 1:25–1:45 — explicit human confirmation

**Send:**

```text
Confirm wallet <PUBLIC_DEVNET_WALLET>, delegation
<FULL_DELEGATION_ADDRESS>, revoke-now.
```

**Required visible result:** the agent rescans, then calls the prepare endpoint
and reports that simulation passed. The response must say **unsigned** and **not
sent**, and the exact authenticated receipt callback must remain preserved.

**Say:**

> “The target is refetched and owner-checked. The API builds one revoke
> instruction and simulates it, but cannot sign or send.”

### 1:45–2:15 — wallet is the authority

**Screen:** external wallet or compatible Action client preview.

Show:

- devnet;
- owner/fee payer;
- full delegation account;
- Subscriptions program ID;
- revoke instruction;
- the human clicking approve.

Then show the real transaction signature.

**Say:**

> “The separate wallet decodes the transaction. I compare the network, signer,
> target, and instruction, then approve here—not in the agent.”

This signing and broadcast happens in the external wallet. It is not a hidden
CancelProof send path.

### 2:15–2:38 — verified receipt

**Screen:** Telegram receipt response and Solana Explorer.

Return only the public transaction signature in Telegram. The agent must POST
the same wallet and signature to the preserved `links.next.href`. If still
confirming—or finalized while the RPC is still loading transaction bytes—it
may follow only the callback's returned **Check again** action.

**Required visible result:** finalized transaction, exact explorer URL, and the
correct postcondition for the recorded action. For a delegation revocation, the
target account should be absent.

**Say:**

> “CancelProof authenticates the five-minute intent, fetches the finalized
> transaction, and matches the normalized transaction intent. Only the
> Actions-required recent blockhash may differ; fee payer, accounts, and
> instruction data stay bound. Then it checks that this delegation is gone.”

### 2:38–2:55 — show the harder subscription branch

**Screen:** concise terminal or Telegram scan of the real subscription-plan
fixture.

**Say:**

> “Subscriptions are different. With a matching plan, cancellation expires at
> the earlier of the next billing boundary or one second after the inclusive
> plan end; a missing or mismatched plan may expire immediately. CancelProof
> rescans the program-populated expiry, waits when cancellation is pending, and
> routes to revocation only after expiry.”

End on the repository URL and license.

## If the wallet/Action client cannot access localhost

Do not expose the API publicly just to finish a recording. Either:

1. use an Action client running on the same host that can consume the unsigned
   transaction and hand it to the wallet; or
2. use the CLI to prepare the transaction, then transfer the unsigned payload
   to reviewed external wallet tooling.

Never add a private key to CancelProof, ZeroClaw, submitted source, shell
history, or screen capture.

## Capture list for the submission

- unedited video URL, at most three minutes;
- public repository and exact commit;
- devnet transaction signature;
- full test delegation address;
- finalized status and postcondition;
- prompt-injection transcript and tool trace;
- ZeroClaw version;
- disclosure that the implementation is local/self-hosted;
- disclosure that the devnet and mainnet unsigned simulations used only
  third-party public data and caused no state change.

## Current gaps

- Telegram has not been configured.
- No public deployment has been tested.
- No real allowance has been cancelled through this build.
- No demo video has been recorded.
- A human-controlled low-value devnet allowance, external-wallet flow,
  signature, broadcast, and receipt are required.
