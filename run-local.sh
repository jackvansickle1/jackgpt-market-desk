#!/usr/bin/env bash
set -euo pipefail

cancelproof_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cancelproof_node_bin=${CANCELPROOF_NODE_BIN:-node}
cancelproof_zeroclaw=${CANCELPROOF_ZEROCLAW_BIN:-zeroclaw}
cancelproof_api_log="$cancelproof_root/data/state/cancelproof-api.log"

cd "$cancelproof_root"

if ! command -v "$cancelproof_node_bin" >/dev/null 2>&1; then
  echo "Node runtime not found: $cancelproof_node_bin" >&2
  exit 1
fi
if ! command -v "$cancelproof_zeroclaw" >/dev/null 2>&1; then
  echo "ZeroClaw runtime not found: $cancelproof_zeroclaw" >&2
  exit 1
fi
if [[ ! -f "$cancelproof_root/dist/src/server.js" ]]; then
  echo "Build CancelProof first with: npm run build" >&2
  exit 1
fi

export CANCELPROOF_HOST=${CANCELPROOF_HOST:-127.0.0.1}
export CANCELPROOF_PORT=${CANCELPROOF_PORT:-8787}
export CANCELPROOF_NETWORK=${CANCELPROOF_NETWORK:-mainnet}
export SOLANA_RPC_URL=${SOLANA_RPC_URL:-https://api.mainnet-beta.solana.com}
: "${CANCELPROOF_WALLET:?Set CANCELPROOF_WALLET to a public wallet address}"

mkdir -p "$cancelproof_root/data/state"
"$cancelproof_node_bin" "$cancelproof_root/dist/src/server.js" \
  >>"$cancelproof_api_log" 2>&1 &
cancelproof_api_pid=$!

cleanup_cancelproof() {
  kill "$cancelproof_api_pid" 2>/dev/null || true
  wait "$cancelproof_api_pid" 2>/dev/null || true
}
trap cleanup_cancelproof EXIT INT TERM

for _ in {1..40}; do
  if curl -fsS "http://127.0.0.1:${CANCELPROOF_PORT}/health" >/dev/null; then
    break
  fi
  sleep 0.25
done

if ! curl -fsS "http://127.0.0.1:${CANCELPROOF_PORT}/health" >/dev/null; then
  echo "CancelProof API failed to start; inspect $cancelproof_api_log" >&2
  exit 1
fi

"$cancelproof_zeroclaw" daemon --config-dir "$cancelproof_root"
