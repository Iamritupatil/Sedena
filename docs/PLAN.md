# Plan

## Spike

### What worked
- **Crash-safe workflow on Omega.** `src/spike/workflow.ts` builds 5 steps with `defineWorkflow` and runs them with `app.runWorkflow(workflow, input, { threadId: "spike", checkpointer })`, where `checkpointer = createWorkflowCheckpointer({ store: new FileWorkflowRunStore(...), durability: "sync" })`. That is Omega's own checkpoint and resume, with nothing home-made: on restart, Omega sees the thread's newest run still marked running and resumes it from its last saved checkpoint.
- **Kill test.** `scripts/kill-test.ps1` (Windows PowerShell, `Stop-Process -Force`) and `scripts/kill-test.sh` (Git Bash, `kill -9`) both PASS with 5 s steps. In each run the resume started from the checkpoint at superstep 2 with `next [step3]`, so steps 1–2 were skipped, step 3 resumed, and steps 4–5 ran once.
- **Tirion headless.** One manual `runTirion` run in a scratch repo with "add a function add(a, b) with a Vitest test" returned exit 0 after 33 s. The diff added `package.json` (vitest devDependency), `src/add.js` and `src/add.test.js`.
- **`resetWorktree(repoDir, branch)`.** It creates `<repo>-worktrees/<branch>` on a new branch at HEAD. A second call resets the branch to HEAD and runs `git clean -ffd`. It refuses a non-empty folder that is not its worktree, and a branch checked out elsewhere.

### What didn't, or needs care
- The npm package `@omega/core` belongs to an unrelated third party. Omega publishes as `@future-agi/omega-core` (1.7.0, pinned exactly).
- A checkpoint is taken only between steps. The step in flight at the kill (step 3) runs again from its start, and Omega warns `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`. Real steps need idempotency keys.
- The file store encrypts and needs a writable `~/.omega` (or `OMEGA_HOME`, or `OMEGA_STORE_KEY`). Without one, the first run failed with `OMEGA_STORE_KEY_UNAVAILABLE`.
- `omega workflow run` saves a run only when it returns, so only the checkpointer makes a killed run resumable.
- In Tirion's sandbox on this machine, Node's `spawn` gets `EPERM`. Vitest and the Tirion hand test had to run outside it.
- Tirion ran with `--access workspace` and no `--allow-network`, so it did not install vitest. The test it wrote was not run.
- Cookbook 52 (`CommandSubagentRunner`, `omega subagent run`) was read but not used. A direct child process with a git diff covers spec 00. Revisit it if supervision or replay is needed.

### Tirion headless command
```
tirion --cd <cwd> --prompt - --mode build --access workspace --quiet [--build-provider-profile <provider>] [--build-base-model <model>]
```
The prompt goes on stdin. `--build-provider-profile` (defaulting to `google` for Gemini models) and `--build-base-model` pick the Build provider and model (from `TIRION_MODEL`, e.g. `gemini-2.5-flash`). Tirion's `google` provider profile (`tirion providers show google`) authenticates with its stored credential or `GOOGLE_API_KEY` / `TIRION_GOOGLE_KEY`. The Investigator uses Omega's direct `google:<model>` route (`GEMINI_API_KEY`, or `GOOGLE_API_KEY` alias), falling back to `tirion --mode plan` (read-only) when no model key is configured. `runTirion` builds the diff in a temporary git index against the commit HEAD pointed at before the run (`git diff --cached --binary`, untracked files included).

### How Omega checkpoints are stored
- They live in a single file, `runs/omega-workflow-runs.json`, written by `FileWorkflowRunStore`. It holds one run record per run, and `metadata.threadId` ties a record to its thread.
- The file is AES-256-GCM encrypted. Its header is `omega-encrypted-store v2 aes-256-gcm <key id> workflow-runs`, and the key is `~/.omega/store.key`.
- With `durability: "sync"`, each checkpoint is written before the next superstep starts. Each round is appended as a delta checkpoint. `maxCheckpoints: Infinity` keeps every checkpoint.
- A checkpoint holds the workflow input, every finished step's output, the step records and `nextNodeIds`. `app.getWorkflowState(threadId, { checkpointer })` reads the newest one.
