# 02 · Core loop: one crash becomes one checked pull request

Back in the sedena repo. Build the smallest version that works end to end for ONE incident.

## Config
.env.example with: GITHUB_TOKEN, GITHUB_REPO (owner/name of the shop), WATCHED_REPO_DIR (local clone of the shop), SONAR_TOKEN, SONAR_ORG, SONAR_PROJECT_KEY, SONAR_HOST (default https://sonarcloud.io), OMEGA_MODEL (e.g. google:gemini-2.5-flash with GEMINI_API_KEY; optional: empty falls back to Tirion), TIRION_MODEL (e.g. gemini-2.5-flash), TIRION_PROVIDER (default google for Gemini models), TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, NIGHT_BUDGET_USD (default 3), INGEST_PORT (default 8787). Load and validate it in src/config.ts and fail fast with a clear message.

## Modules
- src/ingest/server.ts: POST /ingest, validates the payload, hands it to the Watcher, responds 202 at once.
- src/safety/scrub.ts: masks emails, bearer and API tokens, card numbers, phone numbers and IP addresses. Tests cover each kind.
- src/watcher/: fingerprint = error type + message with numbers and ids normalized + the top 3 stack frames from the app's own files. A known fingerprint only raises its counter; a new one opens an incident in the ledger. No model is used here.
- src/ledger/: file-based store under runs/. An item record per incident and sweep item (id, kind, state, steps done, evidence, timestamps), written atomically (write to a temp file, then rename). Plus an append-only run log runs/night-YYYY-MM-DD.jsonl: one JSON line per event, and a heartbeat line every 60 seconds.
- src/tools/sonar.ts: SonarQube Web API client: open issues for a file and line range, rule details for a rule key, open issues by rule key, PR quality gate status.
- src/tools/github.ts: push a branch, find a PR by branch name, create a PR (title, body with the evidence).
- src/tools/tests.ts: run the shop's whole test suite, or one test file, in a given directory, and return pass/fail with output.

## The incident workflow (an Omega workflow, one run per incident)
Steps, each checkpointed by Omega:
1. **investigate**: the Investigator gets the scrubbed stack and the source around the top frames, and returns JSON `{ cause, files, lines }`. With a model key configured (OMEGA_MODEL such as `google:gemini-2.5-flash` plus its key, e.g. `GEMINI_API_KEY` or `GOOGLE_API_KEY`), it is an Omega agent on OMEGA_MODEL. With no model key, the same prompt goes to Tirion headless in plan mode (read-only, `runTirion` with `mode: "plan"`, run in the app folder), and its answer is parsed; a plan-mode run that changes files is rejected. Then sonar.ts checks for open issues on those lines, and records the matched issue key, its rule key, and how many days ago it was created.
2. **fix**: resetWorktree on branch `sedena/<incident-id>`, then runTirion with a prompt containing the diagnosis, the rule key and the rule's description, asking for (a) one test that reproduces the error and fails, then (b) the smallest fix that makes it pass, touching only the diagnosed files.
3. **verify (first version)**: the new test fails on the base commit, passes on the fix, and the full suite passes. Record each result as evidence.
4. **open PR**: push the branch, find or create the PR (look it up by branch name first, so a retry never opens a duplicate), and put the evidence in its body.

## CLI
src/cli.ts with `sedena start` (ingest server + Watcher + workflow runner), `sedena status` (items and their states, from the ledger).

## Done when
With the shop running locally and bug A triggered once by hand: one incident opens, Tirion writes a failing test and a fix, the three checks pass, and one PR appears on the shop repo. Repeats of the same error only raise the counter.
