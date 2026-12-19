# 07 · The night: scripts and checklist

- scripts/start-night.ps1 (and .sh): checks the config, starts the shop (from WATCHED_REPO_DIR), starts Sedena, starts the traffic script, and prints where the run log is.
- `FAST=1` mode (traffic compressed into 15 minutes, report sent at the end) for practice runs.
- scripts/judge-demo.ps1 (and .sh): the whole flow in about two minutes: start in FAST mode, trigger one bug, run the pull-the-plug step during the sweep, show what resumed, print the report.
- `sedena status` shows: uptime, heartbeats, items by state, spend versus the budget.
- docs/NIGHT.md: a checklist for the official run: machine settings (sleep off, power plugged in), the start command, what to look at in the morning, and which files to commit (runs/night-*.jsonl, runs/report-*.md).

## Done when
A 2-hour practice run finishes on its own with heartbeats every minute, at least one incident, one sweep, one restart (done by hand), and a report.
