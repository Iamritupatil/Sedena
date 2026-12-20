# Status (20 Dec 2026)

Nothing is committed or pushed, and no GitHub login on this machine was used. Every test runs with fakes: model, Tirion, Vitest runner, GitHub and SonarQube.

## Done

| Item | What was built |
| --- | --- |
| Spec 02 change | The Investigator has two paths behind one interface (`src/workflow/investigator.ts`). **Tirion headless in read-only plan mode** goes through the same `runTirion` helper as the Fixer (`mode: "plan"`). The answer is parsed from stdout, and a plan run that changes files is rejected. The **direct Omega API** path is used only when `OMEGA_MODEL` and its vendor's `<VENDOR>_API_KEY` are both set. `OMEGA_MODEL` is now optional. Docs updated: spec 02, `.env.example`, PLAN.md. |
| Spec 03 Verifier | `src/verify/verifier.ts` runs the four checks, each recorded as `passed`, `failed` or `not_checked` with its output. Check 4 polls the PR's analysis until it covers the pushed commit. A timeout, a missing SonarQube setup or a missing issue key gives `not_checked`, never `passed`. `src/verify/anticheat.ts` scans for: deleted, skipped or `.only` tests; removed tests; fewer `expect` calls; strict matchers swapped for loose ones; empty or log-only catches (including `.catch(() => {})`); `NOSONAR` and `eslint-disable`; files outside the diagnosis (package.json, lockfiles, config, other sources, anything outside the app folder). A rejected attempt goes back to Tirion once, with the reasons. After a second rejection the item is `left_for_you` and any PR it opened is closed. Every rejection is written to `item.rejections` and to the run log as a `rejected` event. |
| Spec 04 Sweeper | `src/sweep/sweeper.ts` acts after an incident ends `pr_opened` with a SonarQube rule key. Every other open issue of that rule becomes one sweep item `<incident>-sweep-<n>`. It skips the incident's own issue and any issue already in the ledger. Each sweep item runs the same workflow (Fixer, Verifier, PR) on its own branch `sedena/<incident>-sweep-<n>`. A sweep item may have no test: checks 1–2 are then `not_checked` with Tirion's reason, and the decision rests on checks 3–4. `src/runner.ts` runs items one at a time, queues siblings, and leaves sweep items `waiting` when the budget is used up. |

The workflow is now `src/workflow/item.ts`, one Omega workflow per item: `investigate` (incidents only), then `fix_n → verify_n → pr_n → gate_n` for n = 1, 2, then `conclude`. Attempt 2 runs only if attempt 1 was rejected. A step that is already recorded in the ledger is not run again.

## Test results

- `npx vitest run`: **91 passed, 0 failed** (17 files). `npx tsc --noEmit`: clean.
- The anti-cheat tests use diffs that real git generates, with a cheating and a clean sample for each rule.
- The hand-made cheating fix (an empty catch) is rejected, retried with the reason in the prompt, and recorded. This is covered in `test/item-workflow.test.ts`.
- The sweep tests use a fake SonarQube with a fixed issue list. They show one sibling fixed into its own PR, one cheating sibling `left_for_you`, and siblings left `waiting` once the budget runs out.

## Blocked / not done

- **No live end-to-end run.** No working model key, GitHub token or SonarQube token is available. The only key on this machine (TokenRouter) has expired. The Tirion plan-mode Investigator needs no model key, but it has only been tested with a fake Tirion.
- **Budget:** spec 06 (cost meter) is not built, so `sedena start` treats the budget as never used up. The Runner already takes a `budgetLeft()` hook.
- **Check 4 assumption:** it reads `api/project_pull_requests/list` (`status.qualityGateStatus`, `commit.sha`) and `api/issues/search?pullRequest=`. This has not been checked against SonarQube Cloud. If the response has no `commit.sha`, check 4 times out as `not_checked` and never passes. SonarQube's PR analysis lists only new-code issues, so "issue gone" means no open issue of the same rule in that file on the PR.
- **Plan-mode model:** Tirion has no plan-mode model flag, so the Investigator uses Tirion's default model. `TIRION_MODEL` only sets the Fixer's model.
- Vitest, Tirion and the servers must run outside Tirion's sandbox, because Node's `spawn` gets `EPERM` there.

## What you need to do

1. Create `.env` from `.env.example`. Add a `GITHUB_TOKEN` for the Iamritupatil account (repo scope) and a `SONAR_TOKEN`. Leave `OMEGA_MODEL` empty to use Tirion plan mode, or set it together with that vendor's API key.
2. Run the live test: start the shop with `SEDENA_INGEST_URL=http://localhost:8787` (`npm start` in demo-shop/), run `npm run sedena -- start --runs-dir runs/<fresh>`, then trigger bug A: `POST /cart/total` with `{"items":[]}`. Then check the PR, check 4 against SonarQube Cloud, and whether siblings were queued (`npm run sedena -- status`).
3. Review the changes and commit them yourself.
