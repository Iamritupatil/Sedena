#!/usr/bin/env bash
# Spec 07: start a full 6-hour night (or a 15-minute FAST=1 practice run).
#
#   scripts/start-night.sh [--runs-dir runs] [--shop-port 3000] [--drain-timeout 1200]    (set FAST=1 for 15-minute mode)
set -euo pipefail
cd "$(dirname "$0")/.."

RUNS_DIR="${RUNS_DIR:-runs}"
SHOP_PORT="${SHOP_PORT:-3000}"
DRAIN_TIMEOUT_SECONDS="${DRAIN_TIMEOUT_SECONDS:-1200}"
while [ $# -gt 0 ]; do
  case "$1" in
    --runs-dir) RUNS_DIR="$2"; shift 2 ;;
    --shop-port) SHOP_PORT="$2"; shift 2 ;;
    --drain-timeout) DRAIN_TIMEOUT_SECONDS="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

mkdir -p "$RUNS_DIR"
RUNS_DIR="$(cd "$RUNS_DIR" && pwd)"

echo "start-night: checking config..."
node src/cli.ts check

INGEST_PORT="${INGEST_PORT:-8787}"
RUN_LOG="$RUNS_DIR/night-$(date -u +%Y-%m-%d).jsonl"
SHOP_PID=""
SEDENA_PID=""
TRAFFIC_PID=""

cleanup() {
  for p in "$TRAFFIC_PID" "$SEDENA_PID" "$SHOP_PID"; do
    if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then
      kill -9 "$p" 2>/dev/null || true
      wait "$p" 2>/dev/null || true
    fi
  done
}
trap cleanup EXIT

(cd "$WATCHED_REPO_DIR" && PORT="$SHOP_PORT" SEDENA_INGEST_URL="http://localhost:$INGEST_PORT" node src/server.ts >"$RUNS_DIR/shop.out.log" 2>"$RUNS_DIR/shop.err.log") &
SHOP_PID=$!
echo "start-night: shop started in $WATCHED_REPO_DIR on http://localhost:$SHOP_PORT (pid $SHOP_PID)"

node src/cli.ts start --runs-dir "$RUNS_DIR" >"$RUNS_DIR/sedena.out.log" 2>"$RUNS_DIR/sedena.err.log" &
SEDENA_PID=$!
echo "start-night: sedena started (pid $SEDENA_PID)"

deadline=$(( $(date +%s) + 20 ))
until curl -sf "http://localhost:$SHOP_PORT/products" >/dev/null 2>&1; do
  if ! kill -0 "$SHOP_PID" 2>/dev/null; then echo "start-night: shop exited early" >&2; exit 1; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then echo "start-night: shop timeout" >&2; exit 1; fi
  sleep 0.2
done

(cd "$WATCHED_REPO_DIR" && node scripts/traffic.ts --base "http://localhost:$SHOP_PORT" >"$RUNS_DIR/traffic.out.log" 2>"$RUNS_DIR/traffic.err.log") &
TRAFFIC_PID=$!
echo "start-night: traffic started (pid $TRAFFIC_PID, FAST=${FAST:-0})"
echo "start-night: run log is $RUN_LOG"
echo "start-night: check progress anytime with: node src/cli.ts status --runs-dir \"$RUNS_DIR\""

wait "$TRAFFIC_PID"
echo "start-night: traffic finished"

count_active_items() {
  node - "$RUNS_DIR/items" <<'EOF'
const fs = require("node:fs");
const path = require("node:path");
const dir = process.argv[2];
const active = new Set(["open", "investigating", "fixing", "verifying", "opening_pr", "checking_gate", "concluding"]);
let n = 0;
try {
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const item = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
    if (active.has(item.state)) n++;
  }
} catch {}
process.stdout.write(String(n));
EOF
}

drain_deadline=$(( $(date +%s) + DRAIN_TIMEOUT_SECONDS ))
last_active=-1
while kill -0 "$SEDENA_PID" 2>/dev/null; do
  active_count="$(count_active_items)"
  if [ "$active_count" -eq 0 ]; then
    echo "start-night: ledger drained (0 active items)"
    break
  fi
  if [ "$active_count" -ne "$last_active" ]; then
    echo "start-night: draining ledger ($active_count active item(s) remaining, max ${DRAIN_TIMEOUT_SECONDS}s)..."
    last_active="$active_count"
  fi
  if [ "$(date +%s)" -ge "$drain_deadline" ]; then
    echo "start-night: drain timeout (${DRAIN_TIMEOUT_SECONDS}s) reached with $active_count active item(s) still pending"
    break
  fi
  sleep 5
done

if [ "${FAST:-0}" = "1" ]; then
  echo "start-night: FAST=1 mode - generating and sending morning report..."
  node src/cli.ts report --runs-dir "$RUNS_DIR"
fi
