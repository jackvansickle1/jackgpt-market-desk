#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 TELEGRAM_USER_ID TELEGRAM_CHAT_ID" >&2
  exit 2
fi

cancelproof_user_id=$1
cancelproof_chat_id=$2

if [[ ! $cancelproof_user_id =~ ^-?[0-9]+$ ]]; then
  echo "TELEGRAM_USER_ID must be numeric." >&2
  exit 2
fi
if [[ ! $cancelproof_chat_id =~ ^-?[0-9]+$ ]]; then
  echo "TELEGRAM_CHAT_ID must be numeric." >&2
  exit 2
fi

cancelproof_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cancelproof_bin=${CANCELPROOF_ZEROCLAW_BIN:-zeroclaw}
cancelproof_config="$cancelproof_root/config.toml"

cd "$cancelproof_root"

if ! command -v "$cancelproof_bin" >/dev/null 2>&1; then
  echo "ZeroClaw v0.8.3 binary not found: $cancelproof_bin" >&2
  exit 1
fi
if [[ ! -f $cancelproof_config ]]; then
  echo "Config not found at $cancelproof_config" >&2
  exit 1
fi
"$cancelproof_bin" config set \
  peer_groups.cancelproof_owner.external_peers \
  "[\"$cancelproof_user_id\"]" \
  --no-interactive \
  --config-dir "$cancelproof_root"

"$cancelproof_bin" config set \
  cron.renewal_watch.delivery.to \
  "$cancelproof_chat_id" \
  --no-interactive \
  --config-dir "$cancelproof_root"

echo "Paste the Telegram bot token at the masked prompt."
"$cancelproof_bin" config set \
  channels.telegram.guardian.bot_token \
  --config-dir "$cancelproof_root"

"$cancelproof_bin" config set \
  channels.telegram.guardian.enabled \
  true \
  --no-interactive \
  --config-dir "$cancelproof_root"

"$cancelproof_bin" config set \
  sop.sops_dir \
  "$cancelproof_root/data/sops" \
  --no-interactive \
  --config-dir "$cancelproof_root"

"$cancelproof_bin" sop validate --config-dir "$cancelproof_root"
"$cancelproof_bin" skills audit \
  "$cancelproof_root/shared/skills/cancelproof/cancelproof" \
  --config-dir "$cancelproof_root"
"$cancelproof_bin" skills list \
  --agent cancelproof \
  --config-dir "$cancelproof_root"

echo
echo "Channel and policy configured. CancelProof did not read or import any existing Codex credential."
echo "Complete ZeroClaw model authentication through its provider flow:"
echo "  $cancelproof_bin auth login --model-provider openai-codex --config-dir $cancelproof_root"
echo
echo "Then start in the foreground with:"
echo "  $cancelproof_bin daemon --config-dir $cancelproof_root"
echo
echo "Then DM the bot: /cancelproof track Prime 14.99 USD monthly renews 2026-08-01"
