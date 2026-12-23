# Status (22 Dec 2026)

Committed and pushed on `Iamritupatil/Sedena` (`main`), with SonarQube Quality Gate passing on `main` (`Iamritupatil_Sedena`).

## What works

- **Full agent backend (Specs 00–08)**:
  - **Watcher (`Vigil`) & Ingest (`src/ingest/server.ts`, `src/watcher/`, `src/safety/scrub.ts`)**: `POST /ingest`, PII/token scrubbing, stack-frame fingerprinting, repeat deduplication.
  - **Investigator (`Quaestor`, `src/workflow/investigator.ts`)**: Omega agent (`google:gemini-4-hydrogen` or configured `OMEGA_MODEL`) with read-only Tirion `--mode plan` fallback, plus SonarQube issue/rule lookup (`src/tools/sonar.ts`) including `appPath` fallback for repo-root SonarCloud projects.
  - **Fixer (`Faber`, `src/workflow/item.ts`, `src/tools/tirion.ts`, `src/tools/git.ts`)**: Per-item git worktree with linked `demo-shop/node_modules`, headless Tirion (`--result-file` cost/usage extraction), and isolated subprocess env (`SEDENA_INGEST_URL` cleared).
  - **Verifier (`Censor`, `src/verify/`)**: Checks 1–3 (`failsOnBase`, `passesOnFix`, `fullSuite`), Check 4 (`qualityGateCheck`), and anti-cheat diff scan (`scanDiff`), with one retry before `left_for_you`.
  - **Sweeper (`Aedile`, `src/sweep/sweeper.ts`)**: Queues sibling SonarQube issues of the same rule, scoped to `appPath` when set.
  - **Crash-safe checkpoints & resume (`src/runner.ts`, `src/resume/analyze.ts`)**: Omega `FileWorkflowRunStore` checkpoints + `scripts/pull-the-plug.ps1` / `.sh`.
  - **Cost meter & Reporter (`Scriba`, `src/cost/meter.ts`, `src/report/`)**: `costs.jsonl` and `cost.recorded` log fallback, `NIGHT_BUDGET_USD` cap, `google:gemini-4-hydrogen` fallback pricing, `sedena report`, 07:00 scheduler, idempotent Telegram delivery (`📜 ACTA DIURNA` header + `/report` link).
  - **The Court UI (`Spec 08`, `src/report/court.ts`) & exported demo (`web/public/demo/`)**: Live dashboard on `GET /`, Roman edict UI on `GET /report`, full-screen courtroom on `GET /court`, and static exports linked directly on the Astro site (`/demo/report.html` and `/demo/court.html`).
- **Hash-chained log verification (`src/ledger/verify.ts`)**: `node src/cli.ts verify-log` verifies the SHA-256 chain on `runs/night-*.jsonl` and summarizes shift metrics from the ledger or directly from `night-*.jsonl` on a fresh clone.
- **PowerShell 5.1 & Bash scripts (`scripts/*.ps1`, `scripts/*.sh`)**: All `.ps1` scripts pass PowerShell 5.1 syntax checks, `.sh` scripts are marked executable (`100755`), and `judge-demo` sends the recorded bug A payload directly to `POST /ingest` without requiring `demo-shop/node_modules`.

## Verification

- `npm run typecheck` (`tsc --noEmit`): passed.
- `npm run test:coverage`: **28 test files passed, 151 tests passed** (93.81% statements, 95.7% lines).
- `npm --prefix demo-shop run test:coverage`: **10 test files passed, 16 tests passed**.
- `npm --prefix web run check` & `npm --prefix web run build`: 0 errors, 18 static pages built.
- GitHub Actions `SonarQube` workflow on `main` and `Iamritupatil_Sedena` Quality Gate: **OK**.

## Completed 6-hour run & pull requests

- **6-hour run (`runs/night-2026-12-21.jsonl`, `runs/night-2026-12-22.jsonl`)**: 42,348 requests, 2,328 raw HTTP 500s deduplicated to 4 unique incidents (99.8% dedup), 6/6 sibling sweeps fixed, 10 PRs opened (`#7`–`#16`: `#7`–`#14` merged into `main`, `#15` and `#16` open with passing checks), 0 anti-cheat rejections, 1 restart, 2,943 SHA-256 hashed log lines verified, `$1.4005` spend.
- Sedena fixed a real crash in its own command line in PR #23, log in runs/self-fix/.

## Environment notes

1. **Windows OS sandbox**: Vitest `forks` pool and nested headless `tirion` require running outside Tirion's Windows sandbox (`spawn EPERM` / `Access is denied` inside it).
2. **Telegram**: Optional (`TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` can be configured in `.env`; when unset, delivery reports as `not_checked` and reports are viewed via Acta Diurna).
