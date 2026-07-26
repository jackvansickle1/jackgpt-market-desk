# CancelProof Tier 1 on ZeroClaw v0.8.3

This stock-release setup is intentionally narrow: one private Telegram
operator, one local subscription ledger, a daily seven-day renewal audit, one
manual post-cancellation-charge SOP, and a loopback prepare-only Solana API.
CancelProof can scan public state and return a simulated unsigned transaction.
Neither ZeroClaw nor the API can load a wallet key, sign, broadcast, contact a
merchant, or file a bank dispute.

## What is already verified

- Official ZeroClaw v0.8.3 x86_64 GNU binary, exposed through
  `CANCELPROOF_ZEROCLAW_BIN`
- Official release archive SHA-256: `662abfa20afc5790538e69aebc1be60e188d34ba64f96fd81505bbcdd8edce44`
- `sop validate`: one valid four-step SOP
- `skills audit`: passed
- `skills list --agent cancelproof`: skill is loaded
- daemon smoke test: gateway, durable SOP store, and cron scheduler started; declarative job was synced and bound to agent `cancelproof`
- `npm run check`: build, live-evidence-script typecheck, and 31 tests passed
- no-key/no-send unsigned preparation and simulation captured on devnet and
  mainnet public state

## Supply the two Telegram IDs

Create a bot through Telegram's official `@BotFather`, send the bot `/start`, then use the official Bot API to inspect that update. Keep the token out of shell history:

```bash
read -rsp "Telegram bot token: " CANCELPROOF_BOT_TOKEN; echo
curl -fsS "https://api.telegram.org/bot${CANCELPROOF_BOT_TOKEN}/getUpdates" |
  jq '.result[-1].message | {user_id: .from.id, chat_id: .chat.id}'
unset CANCELPROOF_BOT_TOKEN
```

For a private DM, `user_id` and `chat_id` are usually the same positive number. Tier 1 is not designed for a group chat.

## Activate

```bash
cd /path/to/cancelproof-zeroclaw
export CANCELPROOF_ZEROCLAW_BIN=/path/to/zeroclaw
chmod +x ./activate.sh
./activate.sh TELEGRAM_USER_ID TELEGRAM_CHAT_ID
```

The script:

1. installs the Telegram sender allowlist;
2. sets the cron delivery target;
3. prompts for the bot token through ZeroClaw's masked secret input;
4. sets the repository-local SOP path for this checkout;
5. enables Telegram and reruns skill/SOP validation.

The script deliberately does not read or import any existing Codex credential.
After activation, authenticate through ZeroClaw's provider flow:

```bash
"$CANCELPROOF_ZEROCLAW_BIN" auth login \
  --model-provider openai-codex \
  --config-dir "$PWD"
```

## Run

Build once, set the public wallet address, and run the API plus ZeroClaw
foreground processes together:

```bash
npm ci
npm run check
export CANCELPROOF_WALLET=<PUBLIC_WALLET_ADDRESS>
./run-local.sh
```

`run-local.sh` starts the built loopback API, waits for its health endpoint,
then starts ZeroClaw. It stops the API when the foreground process exits. No
combined production service or hosted deployment is claimed.

## Verify

```bash
"$CANCELPROOF_ZEROCLAW_BIN" sop validate --config-dir "$PWD"
"$CANCELPROOF_ZEROCLAW_BIN" skills audit \
  ./shared/skills/cancelproof/cancelproof \
  --config-dir "$PWD"
"$CANCELPROOF_ZEROCLAW_BIN" skills list \
  --agent cancelproof --config-dir "$PWD"
"$CANCELPROOF_ZEROCLAW_BIN" cron list --config-dir "$PWD"
```

Expected live test:

```text
/cancelproof track Prime 14.99 USD monthly renews 2026-08-01
```

The first ledger write should produce a Telegram approval prompt because the agent is supervised. The daily cron runs at 08:00 America/Chicago and stays quiet with the exact `NO_REPLY` sentinel when nothing is actionable.

## Remaining blockers

- A real Telegram bot token, user ID, and private chat ID are required.
- The separate ZeroClaw model-provider login is an operator credential action
  and has not been performed.
- The Telegram/model replay, external-wallet preview, signed devnet
  cancellation, broadcast, and finalized receipt are not yet captured.
- A local devnet fixture harness and its owner material exist only in an ignored
  working-tree path. They are not submitted source and are not evidence of a
  signed cancellation.
- This host reported no available OS sandbox backend during the smoke test. The deployment still has a strict tool allowlist, a workspace-only policy, a single-sender peer allowlist, and localhost-only gateway binding, but installing Landlock/Bubblewrap/Firejail would add OS-level confinement.
- Email/merchant ingestion and automatic cancellation are deliberately outside Tier 1; adding either expands credential and external-action risk.
