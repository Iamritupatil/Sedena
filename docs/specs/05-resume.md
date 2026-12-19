# 05 · Resume: pull the plug, nothing repeats

- Every incident and every sweep item is its own Omega workflow run. Each step is checkpointed before the next starts (from the spike).
- On `sedena start`, find unfinished items in the ledger and resume each at its last unfinished step. Items marked done are skipped.
- Steps with side effects are safe to repeat:
  - fix: the worktree is reset before Tirion runs,
  - open PR: always look the PR up by branch name first,
  - Telegram: record "sent" in the ledger and never send twice.
- scripts/pull-the-plug.ps1 (and .sh):
  1. start Sedena,
  2. wait until a sweep item is in progress (poll `sedena status`),
  3. kill the process hard (Stop-Process -Force / kill -9),
  4. start it again,
  5. print, from the ledger and the run log, which items resumed, at which step, and which steps were NOT repeated (for example "fix for sweep-2: not re-run, PR #14 reused").

## Done when
The pull-the-plug script runs three times in a row without any duplicate PR, duplicate Tirion run for a finished step, or duplicate message.
