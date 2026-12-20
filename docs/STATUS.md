# Status (20 Dec 2026)

Nothing is committed or pushed.

## What works

- **Windows PowerShell 5.1 scripts (`scripts/*.ps1`)**: All four scripts (`judge-demo.ps1`, `kill-test.ps1`, `pull-the-plug.ps1`, `start-night.ps1`) parse with zero errors under Windows PowerShell `5.1.26100.7920` via `[System.Management.Automation.Language.Parser]::ParseFile`.
- **Config & test suites**:
  - `node src/cli.ts check` passes (`watched: E:\projects\Sedena\demo-shop`, `githubRepo: Iamritupatil/Sedena`, `investigator: omega (google:gemini-4-hydrogen)`, `fixer model: gemini-4-hydrogen on google`, `budget: $3.00`, `ingestPort: 8787`).
  - `npm run typecheck` (`tsc --noEmit`), root `npm test` (21 files, 108 tests), and `npm --prefix demo-shop test` (2 files, 8 tests) all pass outside the OS sandbox.
- **Live `FAST=1` pipeline (`runs/practice2`)**:
  - `scripts/start-night.ps1 -Fast -RunsDir runs/practice2` started Sedena, `demo-shop`, and `traffic.ts` (`FAST=1`). `SEDENA_INGEST_URL` is now cleared in `scripts/start-night.ps1`, `runTirion`, and `runTests` (`execProcess`) so Vitest runs in worktrees do not report test crashes back to Sedena's ingest server.
  - **Ingest & deduplication**: Bug A (`POST /cart/total` with an empty cart) opened incident `inc-f1832a5497f0` and grouped repeats (`x7`).
  - **Investigate (`omega` on `google:gemini-4-hydrogen`)**: Diagnosed `src/routes/cart.ts` (`9-12, 16`) and recorded `$0.002723` (`1,235` input / `116` output tokens) using the `google:gemini-4-hydrogen` rate entry added in `src/cost/meter.ts`.
  - **Fix (`tirion` headless on `gemini-4-hydrogen`, `google` profile)**: Created worktree `../Sedena-worktrees/sedena-inc-f1832a5497f0` with linked `demo-shop/node_modules`, wrote reproducing test `test/sedena-inc-f1832a5497f0.test.ts`, fixed `src/routes/cart.ts`, committed `ab77efd930bf92179680de80f776cafe60fba7f5`, and recorded `$0.137119` (`287,832` input / `10,062` output tokens) from Tirion's `--result-file`.
  - **Verify (Checks 1–3 + anti-cheat)**: `failsOnBase` passed (reproduced `500` on base), `passesOnFix` passed, `fullSuite` passed (3 files, 9 tests), and anti-cheat scan was clean.
  - **Report**: `node src/cli.ts report --runs-dir runs/practice2` wrote `runs/practice2/report-2026-12-20.md` (`$0.1406` total spend across investigator, fixer, and reporter).
- **Subfolder SonarQube mapping**: `src/workflow/item.ts`, `src/sweep/sweeper.ts`, and `src/cli.ts` now support SonarQube projects indexed at the git repo root (`demo-shop/...`) while keeping `appDir`-relative diagnosis paths for Fixer and Verifier.

## PR link(s)

- None opened on `Iamritupatil/Sedena` — blocked at `pr_1` (`git push`) by `GITHUB_TOKEN` permissions.

## What's still broken

1. **`GITHUB_TOKEN` in `.env` cannot push branches or open PRs on `Iamritupatil/Sedena` (blocker)**:
   - `pr_1` failed with HTTP `403`: `remote: Permission to Iamritupatil/Sedena.git denied to Iamritupatil.`
   - GitHub REST API checks confirmed the token is a fine-grained PAT for `Iamritupatil` without `contents: write` (`POST /git/refs` -> `403 Resource not accessible by personal access token`) or `pull_requests: write` (`POST /pulls` -> `403 Resource not accessible by personal access token`).
   - Fix in `.env`: set `GITHUB_TOKEN` to a token for `Iamritupatil/Sedena` with **Contents: Read and write** and **Pull requests: Read and write**.
2. **`SONAR_PROJECT_KEY` in `.env` points to an unanalyzed project**:
   - The configured project key (`iamritupatil_sedena-demo-shop`) returns `404` / `0` issues (`Iamritupatil_sedena-demo-shop` has no `lastAnalysisDate`).
   - The analyzed project in org `iamritupatil` is `Iamritupatil_Sedena` (last analyzed `2026-12-20T16:48:40+0000`), which has 15 open issues under `demo-shop/src/` (including `typescript:S3981` and `typescript:S6959` on `demo-shop/src/routes/cart.ts`).
   - Fix in `.env`: set `SONAR_PROJECT_KEY=Iamritupatil_Sedena` so Sonar lookup, Sweeper sibling queuing, and Check 4 quality gate polling work live.
3. **Windows OS sandbox `spawn EPERM`**:
   - Vitest's default `forks` pool and nested headless `tirion` fail inside Tirion's Windows sandbox (`spawn EPERM` / `Access is denied` on `E:\Tirion\home\workspaces`); `npm test`, `sedena start`, and `scripts/start-night.ps1` must run outside the sandbox.
4. **Telegram notifications**:
   - `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are not set in `.env`, so morning report delivery remains `not_checked`.
