#!/usr/bin/env bash
# Spec 05 pull-the-plug test: start Sedena, wait until a sweep item is in progress (checking_gate),
# kill Sedena hard with kill -9, restart it, wait for every item to finish, and print
# from the ledger and run log which items resumed and which steps were NOT repeated.
set -euo pipefail
cd "$(dirname "$0")/.."

DIR="${1:-$(mktemp -d "${TMPDIR:-/tmp}/sedena-plug-XXXXXX")}"
mkdir -p "$DIR"
WORLD_PID=""
RUN1_PID=""
RUN2_PID=""

cleanup() {
  for p in "$RUN1_PID" "$RUN2_PID" "$WORLD_PID"; do
    if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then
      kill -9 "$p" 2>/dev/null || true
      wait "$p" 2>/dev/null || true
    fi
  done
}
trap cleanup EXIT

node scripts/pull-the-plug-world.ts --dir "$DIR" >"$DIR/world.out.log" 2>"$DIR/world.err.log" &
WORLD_PID=$!

deadline=$(( $(date +%s) + 20 ))
until [ -f "$DIR/world.json" ]; do
  if ! kill -0 "$WORLD_PID" 2>/dev/null; then cat "$DIR/world.err.log" >&2; exit 1; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then echo "pull-the-plug: world timeout" >&2; exit 1; fi
  sleep 0.1
done

eval "$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); for (const [k,v] of [["OMEGA_HOME",w.omegaHome],["WATCHED_REPO_DIR",w.shopDir],["GITHUB_API_URL",w.mockUrl],["GITHUB_GIT_REMOTE",w.bare],["SONAR_HOST",w.mockUrl],["TIRION_BIN",w.tirionBin],["INGEST_PORT",w.ingestPort],["RUNS_DIR",w.runsDir],["SHOP_DIR",w.shopDir],["MOCK_URL",w.mockUrl]]) console.log(`export ${k}=${JSON.stringify(String(v))}`)' "$DIR/world.json")"
export GITHUB_REPO="o/shop"
export GITHUB_TOKEN="fake-gh-token"
export SONAR_TOKEN="fake-sonar-token"
export SONAR_ORG="org"
export SONAR_PROJECT_KEY="org_shop"
export OMEGA_MODEL=""
export TIRION_MODEL=""

node src/cli.ts start --runs-dir "$RUNS_DIR" >"$DIR/sedena1.out.log" 2>"$DIR/sedena1.err.log" &
RUN1_PID=$!
echo "pull-the-plug: sedena run 1 started, pid $RUN1_PID"

INGEST_URL="http://127.0.0.1:$INGEST_PORT/ingest"
PAYLOAD=$(node -e 'console.log(JSON.stringify({service:"shop-api",level:"error",message:"Reduce of empty array with no initial value",stack:`TypeError: Reduce of empty array with no initial value\n    at total (${process.env.SHOP_DIR}/src/routes/cart.ts:3:17)`,url:"/cart/total",count:1}))')
deadline=$(( $(date +%s) + 20 ))
until curl -sf -X POST "$INGEST_URL" -H "content-type: application/json" -d "$PAYLOAD" >/dev/null 2>&1; do
  if ! kill -0 "$RUN1_PID" 2>/dev/null; then cat "$DIR/sedena1.err.log" >&2; exit 1; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then echo "pull-the-plug: ingest timeout" >&2; exit 1; fi
  sleep 0.15
done
echo "pull-the-plug: sent crash to $INGEST_URL"

deadline=$(( $(date +%s) + 60 ))
STATUS=""
while true; do
  if ! kill -0 "$RUN1_PID" 2>/dev/null; then echo "pull-the-plug: run 1 exited early" >&2; exit 1; fi
  STATUS=$(node src/cli.ts status --runs-dir "$RUNS_DIR")
  if echo "$STATUS" | grep -Eq 'sweep[[:space:]]+checking_gate'; then break; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then echo "$STATUS" >&2; exit 1; fi
  sleep 0.2
done
printf "pull-the-plug: status before kill:\n%s\n" "$STATUS"

kill -9 "$RUN1_PID"
wait "$RUN1_PID" 2>/dev/null || true
RUN1_PID=""
echo "pull-the-plug: killed run 1 with kill -9"

node src/cli.ts start --runs-dir "$RUNS_DIR" >"$DIR/sedena2.out.log" 2>"$DIR/sedena2.err.log" &
RUN2_PID=$!
echo "pull-the-plug: sedena run 2 started, pid $RUN2_PID"

deadline=$(( $(date +%s) + 60 ))
while true; do
  if ! kill -0 "$RUN2_PID" 2>/dev/null; then cat "$DIR/sedena2.err.log" >&2; exit 1; fi
  STATUS=$(node src/cli.ts status --runs-dir "$RUNS_DIR")
  if echo "$STATUS" | grep -Eq 'incident[[:space:]]+pr_opened' && [ "$(echo "$STATUS" | grep -Ec 'sweep[[:space:]]+pr_opened')" -ge 2 ]; then break; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then echo "$STATUS" >&2; exit 1; fi
  sleep 0.2
done
kill -9 "$RUN2_PID" 2>/dev/null || true
wait "$RUN2_PID" 2>/dev/null || true
RUN2_PID=""
printf "pull-the-plug: status after resume:\n%s\n" "$STATUS"

node scripts/pull-the-plug-report.ts --runs-dir "$RUNS_DIR" --world-dir "$DIR"
