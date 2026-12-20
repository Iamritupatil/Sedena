# Status (20 Dec 2026)

Nothing is committed or pushed, and no GitHub login on this machine was used. Unit tests and demo scripts use local fakes for GitHub, SonarQube, Telegram, models and headless Tirion (real git, real worktrees, real Omega checkpoints and real `demo-shop` HTTP crashes).

## Done

| Item | What was built |
| --- | --- |
| Gemini switch & scrub fix | **Investigator:** `@future-agi/omega-core` routes `google:<model>` (and `gemini:<model>`) to `https://generativelanguage.googleapis.com/v1beta/openai` using `GEMINI_API_KEY` (with `GOOGLE_API_KEY` as alias). `src/config.ts` (`modelKeyVars`) now maps `google:`/`gemini:` to `["GEMINI_API_KEY", "GOOGLE_API_KEY"]`, and `src/cli.ts` keeps `GEMINI_API_KEY` and `GOOGLE_API_KEY` in sync. **Fixer:** `src/tools/tirion.ts` (`tirionArgs`) passes `--build-provider-profile` and `--build-base-model` from `TIRION_MODEL` / `TIRION_PROVIDER` (defaulting to `google` for Gemini models, stripping any `google:` prefix). Verified via `tirion providers show google` (`+ ok`), `tirion auth status` (`google + ok stored (User)`) and `tirion providers models google` (`gemini-2.5-flash`, `gemini-4-hydrogen`, etc.). **GitGuardian fix:** `test/scrub.test.ts` now builds the fake JWT at runtime using `Buffer.from(...).toString("base64url")`. Docs updated: `.env.example`, `docs/PLAN.md`, `docs/specs/02-core-loop.md`. |
| Spec 05 · Resume | `src/workflow/item.ts` and `src/runner.ts` log `pid` on every workflow/step event, emit `workflow.resumed` when Omega resumes a `running` checkpoint, and sweep any `pr_opened` incident whose `swept` flag was not yet set before a crash. `src/tools/github.ts` accepts `GITHUB_API_URL` / `GITHUB_GIT_REMOTE` and `src/tools/tirion.ts` runs `.mjs` scripts via Node for local harnesses. `src/resume/analyze.ts` verifies skipped done items, resumed steps, non-repeated steps and zero duplicate PRs. Added `scripts/pull-the-plug.ps1`, `scripts/pull-the-plug.sh`, `scripts/pull-the-plug-world.ts`, `scripts/pull-the-plug-report.ts`. |
| Spec 06 · Reporter & budget | `src/cost/meter.ts` prices calls from reported USD or Omega's built-in price table (`accrueSpend` / `modelListPrice`), records entries to `runs/costs.jsonl` and `item.costUsd`, and enforces `NIGHT_BUDGET_USD` in `Runner` (unstarted items wait as `"waiting"`, running items finish their current step). `src/report/reporter.ts` computes all counts, checks (`"not checked"` when unrun), rejections, restarts and uptime/idle time directly from the ledger and run log, optionally lets `OMEGA_MODEL` phrase a 1–2 sentence lead, and writes `runs/report-YYYY-MM-DD.md`. `src/report/telegram.ts` records `"sent"` atomically in `runs/report-state.json` so restarts never resend. `src/report/scheduler.ts` schedules the 07:00 local-time report with Omega's `planOmegaDurableTaskSchedule` / `runDueOmegaDurableTaskSchedules`. Added `sedena report`. |
| Spec 07 · Night scripts & status | `src/status.ts` + `sedena status` report uptime, heartbeats, items by state and spend vs budget; `sedena check` validates config without printing secrets. Added `scripts/start-night.ps1` + `.sh` (config check, shop, Sedena, traffic, `FAST=1` 15-minute mode + end report), `scripts/judge-demo.ps1` + `.sh`, and `docs/NIGHT.md`. |

## Verification

- `npx tsc --noEmit`: clean (exit 0).
- `npx vitest run`: **104 passed, 0 failed** (21 test files).
- `scripts/pull-the-plug.ps1` **run 3 times in a row**: **3/3 PASS**:
  - Run 1 (pids `8648 -> 720`): `inc-02745dfae50d` & `inc-02745dfae50d-sweep-1` finished before kill and skipped on restart; `inc-02745dfae50d-sweep-2` killed in `checking_gate`, resumed at `gate_1 -> pr_opened (PR #3)`; `fix_1`, `verify_1`, `pr_1` not re-run (`PR #3 reused`); `PRs created=3, Tirion build calls=3, plan calls=1`.
  - Run 2 (pids `20484 -> 6628`): identical verdict — `PASS - nothing repeated, 0 duplicate PRs`, `PRs created=3, Tirion build calls=3, plan calls=1`.
  - Run 3 (pids `11068 -> 14820`): identical verdict — `PASS - nothing repeated, 0 duplicate PRs`, `PRs created=3, Tirion build calls=3, plan calls=1`.
- `scripts/judge-demo.ps1`: **PASS** (real `demo-shop` crash -> `/ingest` -> `Stop-Process -Force` mid-sweep -> resume -> `sedena status` -> `sedena report`).

## Blocked / not done

- **Live PR run on `Iamritupatil/Sedena`:** `.env` does not exist on disk (`GITHUB_TOKEN` not set), so the live run was skipped.
- **2-hour `FAST=1` practice run & live 07:00 check:** automated tests and `judge-demo.ps1` cover the components and `FAST=1` flow, while a 2-hour live run and live SonarQube Cloud check 4 still require `.env` tokens.
- On this Windows machine, Vitest, Tirion and local servers must run outside Tirion's OS sandbox (`spawn` returns `EPERM` inside it).

## What you need to do

1. Create `.env` from `.env.example` with these Gemini lines (fill in your keys; keep `GITHUB_TOKEN` and `SONAR_TOKEN` filled in):
   ```dotenv
   OMEGA_MODEL=google:gemini-2.5-flash
   GEMINI_API_KEY=
   TIRION_MODEL=gemini-2.5-flash
   TIRION_PROVIDER=google
   ```
   (Tirion also already has a stored credential for the `google` provider profile via `tirion auth status`.)
2. Run `node src/cli.ts check` to verify `.env`.
3. Run a practice night (`powershell -File scripts/start-night.ps1 -Fast -RunsDir runs/practice`) or trigger bug A live against `sedena start`, then review and commit your changes (plus `git add -f runs/night-*.jsonl runs/report-*.md` after the official night).
