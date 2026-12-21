/**
 * The Verifier (Censor): plain code that decides, not the agent. Four checks, each recorded as passed, failed or
 * not_checked with its output, plus the anti-cheat scan. A check that did not run is never recorded as passed.
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { scrub } from "../safety/scrub.ts";
import { execOk, type Exec } from "../tools/exec.ts";
import type { SonarClient } from "../tools/sonar.ts";
import type { TestRun } from "../tools/tests.ts";
import { scanDiff, type AntiCheatHit } from "./anticheat.ts";

export type CheckStatus = "passed" | "failed" | "not_checked";
export interface CheckResult {
  readonly status: CheckStatus;
  readonly exitCode?: number;
  readonly output: string;
}

export interface LocalChecks {
  readonly failsOnBase: CheckResult;
  readonly passesOnFix: CheckResult;
  readonly fullSuite: CheckResult;
  readonly anticheat: AntiCheatHit[];
  /** Why the fix is rejected; empty when checks 1-3 and the scan let it through. */
  readonly reasons: string[];
}

export interface FixUnderTest {
  /** The worktree root and the app folder inside it. */
  readonly worktree: string;
  readonly worktreeApp: string;
  /** The app folder relative to the repository root, with forward slashes ("" when it is the root). */
  readonly appPath: string;
  readonly base: string;
  readonly commit: string;
  /** App-relative path of the new test, or null when Tirion wrote none. */
  readonly testFile: string | null;
  /** App-relative paths changed by the fix. */
  readonly changedFiles: readonly string[];
  readonly diagnosedFiles: readonly string[];
  /** Incidents need a reproducing test; sweep items may have none (checks 1-2 are then not_checked). */
  readonly requireTest: boolean;
  /** Why there is no test, when Tirion said. */
  readonly noTestReason?: string;
}

const tail = (text: string, max = 3000) => scrub(text.length > max ? `...${text.slice(-max)}` : text);

/** Checks 1-3 and the anti-cheat scan. Leaves the worktree at the fix commit. */
export async function runLocalChecks(fix: FixUnderTest, runTests: (dir: string, testFile?: string) => Promise<TestRun>, exec: Exec): Promise<LocalChecks> {
  const git = (args: string[], cwd = fix.worktreeApp) => execOk(exec, "git", args, { cwd });
  const asCheck = (run: TestRun, wantPass: boolean): CheckResult => ({ status: run.passed === wantPass ? "passed" : "failed", exitCode: run.exitCode, output: tail(run.output) });

  let failsOnBase: CheckResult;
  let passesOnFix: CheckResult;
  if (!fix.testFile) {
    const why: CheckResult = { status: "not_checked", output: `no reproducing test: ${fix.noTestReason ?? "Tirion wrote no test file"}` };
    failsOnBase = why;
    passesOnFix = why;
  } else {
    // 1. The new test against the base commit's source (the fix's other files put back).
    try {
      for (const file of fix.changedFiles.filter((f) => f !== fix.testFile)) {
        const existed = (await exec("git", ["cat-file", "-e", `${fix.base}:./${file}`], { cwd: fix.worktreeApp })).exitCode === 0;
        if (existed) await git(["checkout", fix.base, "--", file]);
        else await rm(join(fix.worktreeApp, file), { force: true });
      }
      failsOnBase = asCheck(await runTests(fix.worktreeApp, fix.testFile), false);
    } finally {
      await git(["reset", "--quiet", "--hard", fix.commit], fix.worktree);
    }
    // 2. The new test on the fix.
    passesOnFix = asCheck(await runTests(fix.worktreeApp, fix.testFile), true);
  }
  // 3. The full suite on the fix.
  const fullSuite = asCheck(await runTests(fix.worktreeApp), true);

  // The whole repository's diff, so an edit outside the app folder is caught too; paths are repo-relative.
  const diff = await git(["diff", "--no-color", fix.base, fix.commit], fix.worktree);
  const anticheat = scanDiff(diff, fix.diagnosedFiles.map((f) => (fix.appPath ? `${fix.appPath}/${f}` : f)));

  const reasons: string[] = [];
  if (!fix.testFile && fix.requireTest) reasons.push("no reproducing test was written");
  if (failsOnBase.status === "failed") reasons.push("check 1 failed: the new test does not fail on the base commit, so it does not reproduce the problem");
  if (passesOnFix.status === "failed") reasons.push("check 2 failed: the new test fails on the fix");
  if (fullSuite.status === "failed") reasons.push("check 3 failed: the full suite fails on the fix");
  for (const h of anticheat) reasons.push(`anti-cheat (${h.rule}): ${h.message}`);
  return { failsOnBase, passesOnFix, fullSuite, anticheat, reasons };
}

export interface GateOptions {
  readonly timeoutMs: number;
  readonly intervalMs: number;
  readonly sleep?: (ms: number) => Promise<unknown>;
}

export const DEFAULT_GATE: GateOptions = { timeoutMs: 240_000, intervalMs: 30_000 };

/**
 * Check 4: the pull request's SonarQube quality gate passes AND the original issue is no longer open on it.
 * Polls until SonarQube has analysed `commit`; a timeout, a missing client or a missing issue key is not_checked.
 */
export async function qualityGateCheck(
  sonar: SonarClient | undefined,
  input: { pullRequest: number; commit: string; issue?: { key: string; rule: string; file: string } },
  options: Partial<GateOptions> = {}
): Promise<CheckResult> {
  if (!sonar) return { status: "not_checked", output: "SonarQube is not configured" };
  const opts: GateOptions = { ...DEFAULT_GATE, ...options };
  const intervalMs = Math.max(1, opts.intervalMs);
  const sleep = opts.sleep ?? delay;
  let waited = 0;
  let last = "no analysis yet";
  for (;;) {
    try {
      const analysis = await sonar.pullRequestAnalysis(input.pullRequest);
      if (!analysis) last = `pull request ${input.pullRequest} has no analysis yet`;
      else if (analysis.commit !== input.commit) last = `last analysis is of ${analysis.commit ?? "an unknown commit"}, not ${input.commit}`;
      else if (analysis.qualityGate === "NONE") last = "the quality gate is not computed yet";
      else if (analysis.qualityGate === "ERROR") return { status: "failed", output: `quality gate ERROR on pull request ${input.pullRequest}` };
      else {
        if (!input.issue) return { status: "not_checked", output: `quality gate ${analysis.qualityGate}, but there is no original SonarQube issue to confirm gone` };
        const open = await sonar.issuesOnPullRequest(input.pullRequest, input.issue.file, input.issue.rule);
        if (open.length > 0) return { status: "failed", output: `quality gate ${analysis.qualityGate}, but ${input.issue.rule} is still open in ${input.issue.file}: ${open.map((i) => i.key).join(", ")}` };
        return { status: "passed", output: `quality gate ${analysis.qualityGate}; no open ${input.issue.rule} issue in ${input.issue.file} (original ${input.issue.key})` };
      }
    } catch (err) {
      last = `SonarQube error: ${scrub((err as Error).message)}`;
    }
    if (waited + intervalMs > opts.timeoutMs) return { status: "not_checked", output: `timed out after ${Math.round(waited / 1000)} s of waiting: ${last}` };
    await sleep(intervalMs);
    waited += intervalMs;
  }
}
