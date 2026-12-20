#!/usr/bin/env bash
# Spec 07: start a full 6-hour night (or a 15-minute FAST=1 practice run).
#
#   scripts/start-night.sh [--runs-dir runs] [--shop-port 3000]    (set FAST=1 for 15-minute mode)
set -euo pipefail
cd "$(dirname "$0")/.."

RUNS_DIR="${RUNS_DIR:-runs}"
SHOP_PORT="${SHOP_PORT:-3000}"
while [ $# -gt 0 ]; do
  case "$1" in
    --runs-dir) RUNS_DIR="$2"; shift 2 ;;
    --shop-port) SHOP_PORT="$2"; shift 2 ;;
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

if [ "${FAST:-0}" = "1" ]; then
  echo "start-night: FAST=1 mode - generating and sending morning report..."
  node src/cli.ts report --runs-dir "$RUNS_DIR"
fi
