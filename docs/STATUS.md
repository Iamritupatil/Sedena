# Status (20 Dec 2026)

Nothing is committed or pushed.

## What works

- **Full agent backend (Specs 00–08)**:
  - **Watcher (`Vigil`) & Ingest (`src/ingest/server.ts`, `src/watcher/`, `src/safety/scrub.ts`)**: `POST /ingest`, PII/token scrubbing, stack-frame fingerprinting, repeat deduplication.
  - **Investigator (`Quaestor`, `src/workflow/investigator.ts`)**: Omega agent (`google:gemini-4-hydrogen` or configured `OMEGA_MODEL`) with read-only Tirion `--mode plan` fallback, plus SonarQube issue/rule lookup (`src/tools/sonar.ts`) including `appPath` fallback for repo-root SonarCloud projects.
  - **Fixer (`Faber`, `src/workflow/item.ts`, `src/tools/tirion.ts`, `src/tools/git.ts`)**: Per-item git worktree with linked `demo-shop/node_modules`, headless Tirion (`--result-file` cost/usage extraction), and isolated subprocess env (`SEDENA_INGEST_URL` cleared).
  - **Verifier (`Censor`, `src/verify/`)**: Checks 1–3 (`failsOnBase`, `passesOnFix`, `fullSuite`), Check 4 (`qualityGateCheck`), and anti-cheat diff scan (`scanDiff`), with one retry before `left_for_you`.
  - **Sweeper (`Aedile`, `src/sweep/sweeper.ts`)**: Queues sibling SonarQube issues of the same rule, scoped to `appPath` when set.
  - **Crash-safe checkpoints & resume (`src/runner.ts`, `src/resume/analyze.ts`)**: Omega `FileWorkflowRunStore` checkpoints + `scripts/pull-the-plug.ps1` / `.sh`.
  - **Cost meter & Reporter (`Scriba`, `src/cost/meter.ts`, `src/report/`)**: `costs.jsonl`, `NIGHT_BUDGET_USD` cap, `google:gemini-4-hydrogen` fallback pricing, `sedena report`, 07:00 scheduler, idempotent Telegram delivery (`📜 ACTA DIURNA` header + `/report` link).
  - **The Court UI (`Spec 08`, `src/report/court.ts`)**: Live dashboard on `GET /` (polling `GET /api/status` every 5s) and Roman edict UI on `GET /report` (sealed parchment scroll, 1.5s unroll animation with `prefers-reduced-motion`, `"Hear the herald"` via `window.speechSynthesis`, `"The watch ends. Vale."` + PR links) served alongside `POST /ingest`.
- **PowerShell 5.1 & Bash scripts (`scripts/*.ps1`, `scripts/*.sh`)**: All four `.ps1` scripts pass `[System.Management.Automation.Language.Parser]::ParseFile` on Windows PowerShell `5.1.26100.7920`.
- **CI & Docs**: `.github/workflows/sonarqube.yml` updated to exact case-sensitive SonarCloud keys (`Iamritupatil_Sedena` and `Iamritupatil_sedena-demo-shop`); `README.md` updated with MIT license, SonarQube Cloud link, AI tools credit (Tirion, Claude, Framer), simulated-traffic/planted-bugs disclosure, and overnight metric placeholders.

## Verification

- `npx tsc --noEmit`: passed (`exit 0`).
- `npm test` (outside OS sandbox): **22 test files passed, 109 tests passed, 0 failed**.
- `npm --prefix demo-shop test` (outside OS sandbox): **2 test files passed, 8 tests passed, 0 failed**.
- `node src/cli.ts check`: `sedena check: ok`.
- Live `FAST=1` run (`runs/practice2`): Bug A (`inc-f1832a5497f0`, `x7`) ran end-to-end through `investigate` (`$0.002723`), `fix_1` (`$0.137119`), `verify_1` (Checks 1–3 + anti-cheat passed), and `sedena report` (`$0.1406` total).

## Pull requests opened

- None opened on `Iamritupatil/Sedena` yet — blocked at `pr_1` (`git push`) by `.env` token permissions.

## Remaining external / `.env` blockers

1. **`GITHUB_TOKEN` in `.env` lacks write permissions**:
   - Fine-grained PAT for `Iamritupatil` returns `403 Resource not accessible by personal access token` on `git push` (`contents: write`) and `POST /pulls` (`pull_requests: write`). Update `.env` with a token holding **Contents: Read and write** and **Pull requests: Read and write** on `Iamritupatil/Sedena`.
2. **`SONAR_PROJECT_KEY` in `.env`**:
   - Currently points to `iamritupatil_sedena-demo-shop` (unanalyzed, `404`/`0` issues; the CI workflow now targets `Iamritupatil_sedena-demo-shop` for `demo-shop/` once pushed/analyzed, while `Iamritupatil_Sedena` is already analyzed with 15 open issues under `demo-shop/src/`).
3. **Windows OS sandbox**:
   - Vitest `forks` pool and nested headless `tirion` require running outside Tirion's Windows sandbox (`spawn EPERM` / `Access is denied` inside it).
4. **Telegram**:
   - `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are not configured in `.env`.
