#!/usr/bin/env bash
# Spike A kill test: start the 5-step Omega workflow, kill it hard during step 3, restart it,
# and print which steps resumed and which were skipped. Exits 1 unless the spike passes.
#
#   scripts/kill-test.sh            (STEP_MS=5000 and RUNS_DIR=runs by default)
set -euo pipefail
cd "$(dirname "$0")/.."

STEP_MS="${STEP_MS:-5000}"
RUNS_DIR="${RUNS_DIR:-runs}"
mkdir -p "$RUNS_DIR"
for name in spike.log spike-progress.log omega-workflow-runs.json run1.out.log run1.err.log run2.out.log run2.err.log; do
  rm -f "$RUNS_DIR/$name"
done
echo "kill-test: cleared spike files in $RUNS_DIR"

node src/spike/run.ts --runs-dir "$RUNS_DIR" --step-ms "$STEP_MS" >"$RUNS_DIR/run1.out.log" 2>"$RUNS_DIR/run1.err.log" &
RUN1=$!
echo "kill-test: run 1 started, pid $RUN1"

deadline=$(( $(date +%s) + 30 + 5 * STEP_MS / 1000 ))
until grep -q '^step 3 started' "$RUNS_DIR/spike-progress.log" 2>/dev/null; do
  if ! kill -0 "$RUN1" 2>/dev/null; then echo "kill-test: run 1 exited before step 3 started; see $RUNS_DIR/run1.err.log" >&2; exit 1; fi
  if [ "$(date +%s)" -gt "$deadline" ]; then kill -9 "$RUN1"; echo "kill-test: step 3 never started" >&2; exit 1; fi
  sleep 0.1
done
sleep "$(awk "BEGIN { print $STEP_MS / 2000 }")"
# The pid the workflow itself writes into the progress log (on Windows Git Bash, $! is not the Windows pid).
KILLED_PID=$(sed -n 's/^step 3 started pid=\([0-9]*\).*/\1/p' "$RUNS_DIR/spike-progress.log" | head -n 1)
kill -9 "$RUN1"
wait "$RUN1" 2>/dev/null || true
echo "kill-test: killed pid $KILLED_PID with kill -9 halfway through step 3"

echo "kill-test: run 2 - restarting the same workflow"
node src/spike/run.ts --runs-dir "$RUNS_DIR" --step-ms "$STEP_MS" 2>"$RUNS_DIR/run2.err.log" | tee "$RUNS_DIR/run2.out.log"

node scripts/kill-test-report.ts --runs-dir "$RUNS_DIR" --killed-pid "$KILLED_PID"
