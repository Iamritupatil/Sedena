#!/usr/bin/env bash
# Spec 07: the whole Sedena flow in about two minutes:
# start in FAST mode, trigger bug A in demo-shop, pull the plug mid-sweep, restart, show what resumed,
# print status and print the morning report.
set -euo pipefail
cd "$(dirname "$0")/.."

DIR="${1:-$(mktemp -d "${TMPDIR:-/tmp}/sedena-judge-XXXXXX")}"
mkdir -p "$DIR"
WORLD_PID=""
SHOP_PID=""
RUN1_PID=""
RUN2_PID=""

cleanup() {
  for p in "$SHOP_PID" "$RUN1_PID" "$RUN2_PID" "$WORLD_PID"; do
    if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then
      kill -9 "$p" 2>/dev/null || true
      wait "$p" 2>/dev/null || true
    fi
  done
}
trap cleanup EXIT

export FAST=1
node scripts/pull-the-plug-world.ts --dir "$DIR" >"$DIR/world.out.log" 2>"$DIR/world.err.log" &
WORLD_PID=$!

deadline=$(( $(date +%s) + 20 ))
until [ -f "$DIR/world.json" ]; do
  if ! kill -0 "$WORLD_PID" 2>/dev/null; then cat "$DIR/world.err.log" >&2; exit 1; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then echo "judge-demo: world timeout" >&2; exit 1; fi
  sleep 0.1
done

eval "$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); for (const [k,v] of [["OMEGA_HOME",w.omegaHome],["WATCHED_REPO_DIR",w.shopDir],["GITHUB_API_URL",w.mockUrl],["GITHUB_GIT_REMOTE",w.bare],["SONAR_HOST",w.mockUrl],["TIRION_BIN",w.tirionBin],["INGEST_PORT",w.ingestPort],["RUNS_DIR",w.runsDir],["SHOP_PORT",Number(w.ingestPort)+1]]) console.log(`export ${k}=${JSON.stringify(String(v))}`)' "$DIR/world.json")"
export GITHUB_REPO="o/shop"
export GITHUB_TOKEN="local-demo-gh"
export SONAR_TOKEN="local-demo-sonar"
export SONAR_ORG="org"
export SONAR_PROJECT_KEY="org_shop"
export OMEGA_MODEL=""
export TIRION_MODEL=""

node src/cli.ts start --runs-dir "$RUNS_DIR" >"$DIR/sedena1.out.log" 2>"$DIR/sedena1.err.log" &
RUN1_PID=$!
echo "judge-demo: [1/5] Sedena started in FAST=1 mode (pid $RUN1_PID, runs $RUNS_DIR)"

(cd demo-shop && PORT="$SHOP_PORT" SEDENA_INGEST_URL="http://127.0.0.1:$INGEST_PORT" node src/server.ts >"$DIR/shop.out.log" 2>"$DIR/shop.err.log") &
SHOP_PID=$!

deadline=$(( $(date +%s) + 20 ))
until curl -sf "http://127.0.0.1:$SHOP_PORT/products" >/dev/null 2>&1; do
  if ! kill -0 "$SHOP_PID" 2>/dev/null; then echo "judge-demo: demo-shop exited early" >&2; exit 1; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then echo "judge-demo: demo-shop timeout" >&2; exit 1; fi
  sleep 0.15
done

deadline=$(( $(date +%s) + 20 ))
until grep -q "POST http://" "$DIR/sedena1.out.log" 2>/dev/null; do
  if ! kill -0 "$RUN1_PID" 2>/dev/null; then cat "$DIR/sedena1.err.log" >&2; exit 1; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then echo "judge-demo: sedena 1 timeout" >&2; exit 1; fi
  sleep 0.15
done

curl -s -o /dev/null -X POST "http://127.0.0.1:$SHOP_PORT/cart/total" -H "content-type: application/json" -d '{"items":[]}'
echo "judge-demo: [2/5] Triggered bug A on demo-shop :$SHOP_PORT -> POST /ingest"

deadline=$(( $(date +%s) + 60 ))
while true; do
  if ! kill -0 "$RUN1_PID" 2>/dev/null; then echo "judge-demo: run 1 exited early" >&2; exit 1; fi
  ST=$(node src/cli.ts status --runs-dir "$RUNS_DIR")
  if echo "$ST" | grep -Eq 'sweep[[:space:]]+checking_gate'; then break; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then echo "$ST" >&2; exit 1; fi
  sleep 0.2
done

kill -9 "$RUN1_PID"
wait "$RUN1_PID" 2>/dev/null || true
RUN1_PID=""
echo "judge-demo: [3/5] Pulled the plug (kill -9) mid-sweep"

node src/cli.ts start --runs-dir "$RUNS_DIR" >"$DIR/sedena2.out.log" 2>"$DIR/sedena2.err.log" &
RUN2_PID=$!

deadline=$(( $(date +%s) + 60 ))
while true; do
  if ! kill -0 "$RUN2_PID" 2>/dev/null; then cat "$DIR/sedena2.err.log" >&2; exit 1; fi
  ST=$(node src/cli.ts status --runs-dir "$RUNS_DIR")
  if echo "$ST" | grep -Eq 'incident[[:space:]]+pr_opened' && [ "$(echo "$ST" | grep -Ec 'sweep[[:space:]]+pr_opened')" -ge 2 ]; then break; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then echo "$ST" >&2; exit 1; fi
  sleep 0.2
done
kill -9 "$RUN2_PID"
wait "$RUN2_PID" 2>/dev/null || true
RUN2_PID=""

echo "judge-demo: [4/5] Resumed and finished:"
node scripts/pull-the-plug-report.ts --runs-dir "$RUNS_DIR" --world-dir "$DIR"

echo "judge-demo: [5/5] Status and morning report:"
node src/cli.ts status --runs-dir "$RUNS_DIR"
node src/cli.ts report --runs-dir "$RUNS_DIR"
