# Night shift checklist

## 1. Machine settings (before starting)
- Plug in power and set sleep/hibernate to **Never** when plugged in.
- Disable automatic restarts / Windows Update active hours across 22:00–07:30.
- Keep `OMEGA_HOME` on a writable drive (`E:\Omega` on this PC).
- Verify `.env` is filled in (never commit `.env`):
  - `GITHUB_TOKEN`, `GITHUB_REPO`, `WATCHED_REPO_DIR`
  - `SONAR_TOKEN`, `SONAR_ORG`, `SONAR_PROJECT_KEY`
  - `OMEGA_MODEL=google:gemini-2.5-flash` and `GEMINI_API_KEY` (or leave blank for Tirion plan mode)
  - `TIRION_MODEL=gemini-2.5-flash` and `TIRION_PROVIDER=google`
  - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `NIGHT_BUDGET_USD=3`
- Confirm `npm test` passes at repo root and in `demo-shop/` (so `demo-shop/node_modules` is present for worktree linking).
- Run `node src/cli.ts check` to verify config without printing any secrets.

## 2. Start commands
- **Practice run (15 minutes, `FAST=1`, sends report at the end):**
  - PowerShell: `powershell -File scripts/start-night.ps1 -Fast -RunsDir runs/practice`
  - Bash: `FAST=1 scripts/start-night.sh --runs-dir runs/practice`
- **Official 6-hour night run (scheduled 07:00 report):**
  - PowerShell: `powershell -File scripts/start-night.ps1 -RunsDir runs`
  - Bash: `scripts/start-night.sh --runs-dir runs`
- **Judge demo (~30 seconds):**
  - PowerShell: `powershell -File scripts/judge-demo.ps1`
  - Bash: `scripts/judge-demo.sh`

## 3. Monitoring during the run
- Status (uptime, heartbeats, items by state, spend vs budget):
  `node src/cli.ts status --runs-dir runs`
- Live log: `runs/night-YYYY-MM-DD.jsonl` (heartbeats appear every 60 seconds).

## 4. What to look at in the morning
1. `runs/report-YYYY-MM-DD.md` (and your Telegram message) — Fires put out, Fires prevented, Left for you, Caught myself, Restarts, Cost and idle time, Needs you.
2. Pull requests opened on GitHub (`sedena/*` branches): review diffs and SonarQube PR checks before merging.
3. Any `left_for_you` or `waiting` items in `node src/cli.ts status`.
4. To regenerate/send the report on demand: `node src/cli.ts report --runs-dir runs`.

## 5. Files to commit after the official night
`runs/` is in `.gitignore`, so force-add only the run log and morning report (`runs/items/` and `runs/omega-workflow-runs.json*` stay local):
```
git add -f runs/night-YYYY-MM-DD.jsonl runs/report-YYYY-MM-DD.md
git commit -m "Add official night shift run log and morning report"
```
