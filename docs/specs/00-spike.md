# 00 · Spike: prove the two risky pieces

Do this before any feature. Work at the repo root, not in web/.

## A. Crash-safe workflow on Omega
- Read the Omega repo (github.com/future-agi/omega), especially cookbook example 39 "crash-safe-workflow", and use Omega's own checkpoint and resume APIs. Do not write a home-made replacement for them.
- Build a demo workflow with 5 steps. Each step sleeps 5 seconds, then appends a line to runs/spike.log.
- Every finished step is checkpointed before the next starts.
- scripts/kill-test.ps1 (and kill-test.sh): start the workflow, kill the process hard during step 3 (Stop-Process -Force / kill -9), restart it, then print which steps resumed and which were skipped.
- Pass: steps 1–2 never run twice, step 3 resumes, steps 4–5 run once.

## B. Tirion as a headless worker
- Read Omega cookbook example 52 "supervise-cli-subagents", and run `tirion --help` to find the non-interactive mode and how to pick a model from the command line.
- Write src/tools/tirion.ts with `runTirion({ cwd, prompt, model? })`. It runs Tirion headless in cwd, waits for it, and returns `{ exitCode, diff, durationMs }`.
- Write src/tools/git.ts with `resetWorktree(repoDir, branch)`. It creates a git worktree on a new branch, or resets it if it already exists, so running twice is safe.
- Test it once by hand with the task "add a function add(a, b) with a Vitest test" in a scratch repo. Unit tests use a fake runner.

## Report
Write a short "Spike" section in docs/PLAN.md: exactly what worked, what didn't, the exact Tirion headless command, and how Omega checkpoints are stored.
