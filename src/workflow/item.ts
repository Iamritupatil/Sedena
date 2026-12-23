/**
 * The item workflow: one Omega workflow run per ledger item (an incident or a sweep item), on thread = item id,
 * checkpointed by Omega's own file run store (docs/PLAN.md, Spike).
 *
 *   incident: investigate -> attempt 1 -> attempt 2 (only if attempt 1 was rejected) -> conclude
 *   sweep:                   attempt 1 -> attempt 2 (only if attempt 1 was rejected) -> conclude
 *   attempt n: fix_n (Tirion in a fresh worktree) -> verify_n (checks 1-3 + anti-cheat) -> pr_n -> gate_n (check 4)
 *
 * After a rejected second attempt the item is "left_for_you" and any PR it opened is closed. Every step reads its
 * input from the ledger item and records its evidence there; a step already recorded is not run again.
 */
import { existsSync, lstatSync, symlinkSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, resolve } from "node:path";
import {
  FileWorkflowRunStore,
  createOmega,
  createWorkflowCheckpointer,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type JsonObject
} from "@future-agi/omega-core";
import { parseTirionCost, recordCost } from "../cost/meter.ts";
import type { ItemRecord, Ledger, RunLog } from "../ledger/ledger.ts";
import { scrub } from "../safety/scrub.ts";
import { execOk, execProcess, type Exec } from "../tools/exec.ts";
import { resetWorktree } from "../tools/git.ts";
import type { GitHubClient } from "../tools/github.ts";
import { lookupIssue, type SonarClient, type SonarLookup } from "../tools/sonar.ts";
import type { TestRun } from "../tools/tests.ts";
import type { RunTirionOptions, TirionResult } from "../tools/tirion.ts";
import { qualityGateCheck, runLocalChecks, type CheckResult, type GateOptions, type LocalChecks } from "../verify/verifier.ts";
import type { ReviewOutcome, ReviewStatus, Reviewer } from "../verify/reviewer.ts";
import type { StackFrame } from "../watcher/fingerprint.ts";
import type { Diagnosis, Investigator } from "./investigator.ts";

export interface ItemDeps {
  readonly ledger: Ledger;
  readonly log: RunLog;
  /** The watched app's folder (WATCHED_REPO_DIR); may be a subfolder of its git repository. */
  readonly appDir: string;
  /** Omega agent on OMEGA_MODEL, or Tirion in plan mode when no model key is configured. */
  readonly investigator: Investigator;
  /** Optional Omega second-opinion reviewer on OMEGA_MODEL. Absent: "not_checked". */
  readonly reviewer?: Reviewer;
  readonly sonar?: SonarClient;
  readonly github: Pick<GitHubClient, "pushBranch" | "findPullRequest" | "createPullRequest" | "updatePullRequestBody" | "closePullRequest" | "defaultBranch">;
  readonly runTirion: (options: RunTirionOptions) => Promise<TirionResult>;
  readonly tirionModel?: string;
  readonly tirionProvider?: string;
  readonly runTests: (dir: string, testFile?: string) => Promise<TestRun>;
  readonly gate?: GateOptions;
  readonly exec?: Exec;
  readonly now?: () => Date;
}

/** What investigate (or the Sweeper, for a sweep item) records: the diagnosis and the SonarQube issue. */
export interface DiagnosisEvidence {
  readonly diagnosis: Diagnosis;
  readonly sonar: SonarLookup;
}

export interface ReviewEvidence {
  readonly status: ReviewStatus;
  readonly reason: string;
  readonly file?: string;
  readonly line?: number;
  readonly failingInput?: string;
  readonly model?: string;
  readonly costUsd?: number;
}

interface FixEvidence {
  readonly branch: string;
  readonly worktree: string;
  readonly worktreeApp: string;
  /** The app folder relative to the repository root, with forward slashes ("" when it is the root). */
  readonly appPath: string;
  readonly base: string;
  readonly commit?: string;
  readonly testFile?: string | null;
  readonly changedFiles?: string[];
  readonly tirionOutput: string;
  readonly durationMs: number;
}

type Evidence = Record<string, unknown> & { readonly skipped?: string; readonly reasons?: string[]; readonly outcome?: string };

export const runStoreFile = (runsDir: string) => join(runsDir, "omega-workflow-runs.json");
export const branchFor = (id: string) => `sedena/${id}`;
export const testFileFor = (id: string) => `test/sedena-${id}.test.ts`;
export const ATTEMPTS = [1, 2] as const;
/** Terminal states: the workflow is not run again for these. */
export const DONE_STATES = new Set(["pr_opened", "pr_merged", "left_for_you", "left_for_human", "failed"]);

const tail = (text: string, max = 1500) => scrub(text.length > max ? `...${text.slice(-max)}` : text);
const ev = <T = Evidence>(item: ItemRecord, key: string) => item.evidence[key] as T | undefined;
const ran = (item: ItemRecord, key: string) => ev(item, key) !== undefined && ev(item, key)!.skipped === undefined;

/** Every reason attempt `n` was rejected (fix, checks 1-3, anti-cheat, check 4). */
export function attemptReasons(item: ItemRecord, n: number): string[] {
  return [`fix_${n}`, `verify_${n}`, `gate_${n}`].flatMap((key) => ev(item, key)?.reasons ?? []);
}

/** The app-relative path, or undefined when it points outside the app folder. */
function insideApp(appDir: string, file: string): string | undefined {
  const rel = relative(appDir, resolve(appDir, normalize(file)));
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? undefined : rel.replaceAll("\\", "/");
}

async function sourceAround(appDir: string, frames: readonly StackFrame[], radius = 20): Promise<string> {
  const parts: string[] = [];
  for (const frame of frames) {
    const file = insideApp(appDir, frame.file);
    if (!file) continue;
    let lines: string[];
    try {
      lines = (await readFile(join(appDir, file), "utf8")).split(/\r?\n/);
    } catch {
      continue;
    }
    const from = Math.max(1, frame.line - radius);
    const to = Math.min(lines.length, frame.line + radius);
    const body = lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(4)}${from + i === frame.line ? ">" : " "} ${l}`);
    parts.push(`--- ${file} (lines ${from}-${to}, frame ${frame.fn} at line ${frame.line})\n${body.join("\n")}`);
  }
  return scrub(parts.join("\n\n"));
}

/** Links the worktree app's node_modules to the watched app's installed one, so the worker needs no network. */
export function linkNodeModules(appDir: string, worktreeAppDir: string): string {
  const target = join(appDir, "node_modules");
  const link = join(worktreeAppDir, "node_modules");
  if (!existsSync(target)) throw new Error(`${target} is missing: run npm install in ${appDir} first`);
  let present = false;
  try {
    lstatSync(link);
    present = true;
  } catch {
    present = false;
  }
  if (!present) symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  return link;
}

async function excludeWorktreeLink(worktreeRoot: string, appPath: string, exec: Exec): Promise<void> {
  const commonDir = resolve(worktreeRoot, await execOk(exec, "git", ["rev-parse", "--git-common-dir"], { cwd: worktreeRoot }));
  const excludeFile = join(commonDir, "info", "exclude");
  const entry = appPath ? `/${appPath}/node_modules` : "/node_modules";
  let existing = "";
  try {
    existing = await readFile(excludeFile, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  if (lines.includes(entry)) return;
  await mkdir(join(commonDir, "info"), { recursive: true });
  const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  await writeFile(excludeFile, `${existing}${prefix}${entry}\n`);
}

export function fixPrompt(item: ItemRecord, found: DiagnosisEvidence, testFile: string, previousReasons: readonly string[]): string {
  const { diagnosis, sonar } = found;
  const rule =
    sonar.status === "found"
      ? [`SonarQube flagged these lines ${sonar.createdDaysAgo} days ago: issue ${sonar.issueKey}, rule ${sonar.ruleKey}: ${sonar.message}`,
         sonar.rule ? `Rule "${sonar.rule.name}":\n${sonar.rule.description.slice(0, 3000)}` : `(${sonar.ruleNote ?? "rule details not available"})`].join("\n")
      : `SonarQube: not_checked (${sonar.reason}).`;
  const situation =
    item.kind === "incident"
      ? [
          "A production error in this app needs a fix. Work only inside this folder.",
          "",
          `Error: ${item.error?.type ?? "Error"}: ${item.error?.message ?? ""}`,
          `Request: ${item.error?.url ?? "unknown"}`,
          "Stack (masked):",
          (item.error?.stack ?? "").split(/\r?\n/).slice(0, 12).join("\n")
        ]
      : [
          "SonarQube flagged a risky pattern in this app. It has not crashed here yet, but the same rule caused a",
          `production crash elsewhere (incident ${item.parentId ?? "?"}). Work only inside this folder.`
        ];
  const testStep =
    item.kind === "incident"
      ? `(a) Write ONE Vitest test in the new file ${testFile} that reproduces this error through the app's real code path and FAILS on the current code. Follow the style of the existing tests in test/.`
      : `(a) If the risky case can be shown, write ONE Vitest test in the new file ${testFile} that exercises it through the app's real code and FAILS on the current code. If no such test is possible, write no test and say why in one sentence.`;
  return [
    ...situation,
    "",
    `Diagnosis: ${diagnosis.cause}`,
    `Diagnosed files: ${diagnosis.files.join(", ")}`,
    `Diagnosed lines: ${diagnosis.lines.map((l) => `${l.file}:${l.start}-${l.end}`).join(", ") || "none given"}`,
    rule,
    "",
    "Do exactly this:",
    testStep,
    "(b) Make the smallest fix that makes that test pass, touching only the diagnosed files.",
    "Do not change other tests, package.json, lockfiles or config files. Do not install packages: node_modules is already installed.",
    "Do not skip tests, add empty catch blocks, or add NOSONAR or eslint-disable comments.",
    "Run the new test and the whole suite with `npx vitest run` before you finish.",
    ...(previousReasons.length > 0
      ? ["", "Your previous attempt was rejected for these reasons. Start again from the original code and avoid them:", ...previousReasons.map((r) => `- ${r}`)]
      : [])
  ].join("\n");
}

async function commitAll(exec: Exec, cwd: string, message: string): Promise<void> {
  const git = (args: string[]) => execOk(exec, "git", args, { cwd });
  await git(["add", "--all"]);
  const staged = await exec("git", ["diff", "--cached", "--quiet"], { cwd });
  if (staged.exitCode === 0) return;
  const email = (await exec("git", ["config", "user.email"], { cwd })).stdout.trim();
  const identity = email ? [] : ["-c", "user.name=Sedena", "-c", "user.email=sedena@localhost"];
  await git([...identity, "commit", "--quiet", "--no-verify", "-m", message]);
}

const mark = (c?: CheckResult) => (c?.status === "passed" ? "✅" : c?.status === "failed" ? "❌" : "⚪");
const check = (name: string, c?: CheckResult) =>
  `<details><summary>${mark(c)} ${name}: ${c?.status ?? "not_checked"}</summary>\n\n\`\`\`\n${c?.output ?? "did not run"}\n\`\`\`\n</details>`;

function formatReviewLine(review?: ReviewEvidence): string {
  if (!review) return "Reviewer (second opinion): not_checked (did not run)";
  if (review.status === "object") {
    const loc = review.file && review.line !== undefined ? `${review.file}:${review.line}` : (review.file ?? "?");
    const input = review.failingInput ? `, input ${review.failingInput}` : "";
    return `Reviewer (second opinion): object (${loc}${input}) — ${review.reason}`;
  }
  return `Reviewer (second opinion): ${review.status} — ${review.reason}`;
}

function prBody(item: ItemRecord, n: number, gate?: CheckResult): string {
  const found = ev<DiagnosisEvidence>(item, "investigate");
  const fix = ev<FixEvidence>(item, `fix_${n}`);
  const ver = ev<LocalChecks & { review?: ReviewEvidence }>(item, `verify_${n}`);
  const sonar = found?.sonar ?? { status: "not_checked" as const, reason: "no lookup" };
  const previous = n > 1 ? attemptReasons(item, n - 1) : [];
  return scrub(
    [
      item.kind === "incident"
        ? `Sedena opened this pull request for incident \`${item.id}\` (seen ${item.count ?? 1} time(s)).`
        : `Sedena opened this pull request for sweep item \`${item.id}\`: the same SonarQube rule as incident \`${item.parentId}\`, in another place.`,
      "",
      ...(item.error ? ["## Error", `\`${item.error.type}: ${item.error.message}\` on \`${item.error.url ?? "?"}\``, ""] : []),
      "## Diagnosis",
      found?.diagnosis.cause ?? "",
      `Files: ${(found?.diagnosis.files ?? []).map((f) => `\`${f}\``).join(", ")}`,
      "",
      "## SonarQube",
      sonar.status === "found"
        ? `Issue \`${sonar.issueKey}\`, rule \`${sonar.ruleKey}\`${sonar.rule ? ` (${sonar.rule.name})` : ""}, open for ${sonar.createdDaysAgo} day(s): ${sonar.message}`
        : `not_checked: ${sonar.reason}`,
      "",
      `## Fix (Tirion, attempt ${n})`,
      `New test: \`${fix?.testFile ?? "none"}\`. Changed: ${(fix?.changedFiles ?? []).map((f) => `\`${f}\``).join(", ")}. Tirion ran ${Math.round((fix?.durationMs ?? 0) / 1000)} s.`,
      ...(previous.length > 0 ? ["", "Attempt 1 was rejected:", ...previous.map((r) => `- ${r}`)] : []),
      "",
      "## Checks (Verifier)",
      check("1. New test fails on the base commit", ver?.failsOnBase),
      check("2. New test passes on the fix", ver?.passesOnFix),
      check("3. Full suite passes on the fix", ver?.fullSuite),
      check("4. SonarQube quality gate passes and the issue is gone", gate ?? { status: "not_checked", output: "waiting for SonarQube's analysis of this pull request" }),
      "",
      `Anti-cheat scan: ${ver && ver.anticheat.length > 0 ? ver.anticheat.map((h) => h.message).join("; ") : "clean"}`,
      formatReviewLine(ver?.review)
    ].join("\n")
  );
}

function itemTools(deps: ItemDeps) {
  const exec = deps.exec ?? execProcess;
  const { ledger, log, github } = deps;
  const appDir = resolve(deps.appDir);

  /**
   * One workflow step: skipped if already recorded; otherwise runs `work`, records its evidence (and any rejection
   * reasons) on the item, and logs it. A thrown error marks the item "failed" with the reason.
   */
  const step = (name: string, state: string, work: (item: ItemRecord) => Promise<Evidence>) =>
    tool({
      name: `item_${name}`,
      description: `Sedena item step: ${name}.`,
      inputSchema: { itemId: "string" },
      execute: async ({ itemId }: { itemId: string }): Promise<JsonObject> => {
        const current = await ledger.get(itemId);
        if (!current) throw new Error(`no ledger item ${itemId}`);
        if (current.stepsDone.includes(name)) return { step: name, alreadyDone: true };
        const item = await ledger.update(itemId, () => ({ state }));
        await log.append({ event: "step.started", id: itemId, step: name, pid: process.pid });
        try {
          const evidence = await work(item);
          const reasons = evidence.reasons ?? [];
          await ledger.stepDone(itemId, name, evidence, evidence.outcome ?? state);
          if (reasons.length > 0) {
            const at = (deps.now?.() ?? new Date()).toISOString();
            await ledger.update(itemId, (i) => ({ rejections: [...(i.rejections ?? []), { step: name, reasons: reasons.map(scrub), at }] }));
            await log.append({ event: "rejected", id: itemId, step: name, pid: process.pid, reasons });
          }
          await log.append({ event: "step.finished", id: itemId, step: name, pid: process.pid, skipped: evidence.skipped ?? null, outcome: evidence.outcome ?? null });
          return { step: name, skipped: evidence.skipped ?? null, reasons };
        } catch (err) {
          const message = scrub((err as Error).message);
          await ledger.update(itemId, (i) => ({ state: "failed", evidence: { ...i.evidence, [`${name}_error`]: message } }));
          await log.append({ event: "step.failed", id: itemId, step: name, pid: process.pid, error: message });
          throw err;
        }
      }
    });

  const investigate = step("investigate", "investigating", async (item) => {
    const frames = ev<{ frames?: StackFrame[] }>(item, "fingerprint")?.frames ?? [];
    const prompt = [
      `Error: ${item.error?.type}: ${item.error?.message}`,
      `Request: ${item.error?.url ?? "unknown"}`,
      "Stack:",
      item.error?.stack ?? "",
      "",
      "Source around the app's own frames (> marks the frame's line):",
      await sourceAround(appDir, frames)
    ].join("\n");
    const answer = await deps.investigator(prompt, appDir);
    const raw = answer.diagnosis;
    const files = [...new Set(raw.files.map((f) => insideApp(appDir, f)).filter((f): f is string => f !== undefined && existsSync(join(appDir, f))))];
    if (files.length === 0) throw new Error(`the diagnosis names no file inside the app: ${raw.files.join(", ")}`);
    const lines = raw.lines
      .map((l) => ({ file: insideApp(appDir, l.file), start: Math.min(l.start, l.end), end: Math.max(l.start, l.end) }))
      .filter((l): l is Diagnosis["lines"][number] => l.file !== undefined && files.includes(l.file));
    const diagnosis: Diagnosis = { cause: scrub(raw.cause), files, lines };
    let appPath = "";
    try {
      const repoRoot = resolve(await execOk(exec, "git", ["rev-parse", "--show-toplevel"], { cwd: appDir }));
      appPath = relative(repoRoot, appDir).replaceAll("\\", "/");
    } catch {
      appPath = "";
    }
    const appRanges = lines.map((l) => ({ file: l.file, fromLine: l.start, toLine: l.end }));
    let sonar = await lookupIssue(deps.sonar, appRanges, deps.now);
    if (sonar.status === "not_checked" && appPath && deps.sonar && appRanges.length > 0) {
      const prefixed = await lookupIssue(deps.sonar, appRanges.map((r) => ({ ...r, file: `${appPath}/${r.file}` })), deps.now);
      if (prefixed.status === "found") sonar = prefixed;
    }
    const cost = await recordCost(
      ledger.runsDir,
      { who: "investigator", itemId: item.id, ...(answer.model ? { model: answer.model } : {}), usage: answer.usage },
      { ledger, log, ...(deps.now ? { now: deps.now } : {}) }
    );
    return { diagnosis, sonar, via: answer.via, usage: (answer.usage ?? null) as JsonObject | null, costUsd: cost.usd };
  });

  const fix = (n: number) =>
    step(`fix_${n}`, "fixing", async (item) => {
      if (n > 1 && attemptReasons(item, n - 1).length === 0) return { skipped: `attempt ${n - 1} was not rejected` };
      const found = ev<DiagnosisEvidence>(item, "investigate");
      if (!found) throw new Error("the item has no diagnosis");
      const repoRoot = resolve(await execOk(exec, "git", ["rev-parse", "--show-toplevel"], { cwd: appDir }));
      const appPath = relative(repoRoot, appDir).replaceAll("\\", "/");
      const branch = branchFor(item.id);
      const wt = await resetWorktree(appDir, branch, exec);
      const worktreeApp = join(wt.path, appPath);
      linkNodeModules(appDir, worktreeApp);
      await excludeWorktreeLink(wt.path, appPath, exec);

      const testFile = testFileFor(item.id);
      const prompt = fixPrompt(item, found, testFile, n > 1 ? attemptReasons(item, n - 1) : []);
      const tirion = await deps.runTirion({
        cwd: worktreeApp,
        prompt,
        ...(deps.tirionModel ? { model: deps.tirionModel } : {}),
        ...(deps.tirionProvider ? { providerProfile: deps.tirionProvider } : {})
      });
      const parsedCost = tirion.costUsd ?? parseTirionCost(tirion.output);
      const cost = await recordCost(
        ledger.runsDir,
        {
          who: "fixer",
          itemId: item.id,
          ...(deps.tirionModel ? { model: deps.tirionModel } : {}),
          ...(tirion.usage ? { usage: tirion.usage } : {}),
          ...(parsedCost !== undefined ? { costUsd: parsedCost } : {})
        },
        { ledger, log, ...(deps.now ? { now: deps.now } : {}) }
      );
      const evidence: FixEvidence & { attempt: number; costUsd: number } = { attempt: n, branch, worktree: wt.path, worktreeApp, appPath, base: wt.base, tirionOutput: tail(tirion.output), durationMs: tirion.durationMs, costUsd: cost.usd };
      if (tirion.exitCode !== 0) return { ...evidence, reasons: [`Tirion exited ${tirion.exitCode} after ${Math.round(tirion.durationMs / 1000)} s`] };

      await commitAll(exec, wt.path, `fix: ${diagnosis(found)} (sedena ${item.id}, attempt ${n})`.slice(0, 200));
      const commit = await execOk(exec, "git", ["rev-parse", "HEAD"], { cwd: wt.path });
      if (commit === wt.base) return { ...evidence, reasons: ["Tirion changed nothing"] };
      const names = async (filter: string[]) =>
        (await execOk(exec, "git", ["diff", "--name-only", ...filter, wt.base, commit], { cwd: wt.path }))
          .split(/\r?\n/)
          .filter(Boolean)
          .map((f) => relative(appPath, f).replaceAll("\\", "/"));
      const changedFiles = await names([]);
      const addedTests = (await names(["--diff-filter=A"])).filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f));
      const chosen = addedTests.includes(testFile) ? testFile : (addedTests[0] ?? null);
      return { ...evidence, commit, testFile: chosen, changedFiles };
    });

  const verify = (n: number) =>
    step(`verify_${n}`, "verifying", async (item) => {
      const fixed = ev<FixEvidence & Evidence>(item, `fix_${n}`);
      if (!fixed || fixed.skipped !== undefined) return { skipped: "no fix attempt" };
      if (!fixed.commit) return { skipped: "the fix produced no commit" };
      const found = ev<DiagnosisEvidence>(item, "investigate")!;
      const local = await runLocalChecks(
        {
          worktree: fixed.worktree,
          worktreeApp: fixed.worktreeApp,
          appPath: fixed.appPath,
          base: fixed.base,
          commit: fixed.commit,
          testFile: fixed.testFile ?? null,
          changedFiles: fixed.changedFiles ?? [],
          diagnosedFiles: found.diagnosis.files,
          requireTest: item.kind === "incident",
          ...(fixed.testFile ? {} : { noTestReason: `Tirion wrote no test file. Its last words: ${fixed.tirionOutput.slice(-500) || "(none)"}` })
        },
        deps.runTests,
        exec
      );
      let review: ReviewOutcome;
      let reviewCostUsd: number | undefined;
      if (local.reasons.length > 0) {
        review = { status: "not_checked", reason: "skipped because local checks did not pass" };
      } else if (!deps.reviewer) {
        review = { status: "not_checked", reason: "no model configured" };
      } else {
        try {
          const diff = await execOk(exec, "git", ["diff", "--no-color", "--relative", fixed.base, fixed.commit], { cwd: fixed.worktreeApp });
          const rawReview = await deps.reviewer({
            kind: item.kind,
            ...(item.error ? { error: item.error } : {}),
            sonar: found.sonar,
            diagnosis: found.diagnosis,
            diff,
            appPath: fixed.appPath
          });
          if (rawReview.model !== undefined || rawReview.usage !== undefined) {
            const cost = await recordCost(
              ledger.runsDir,
              { who: "reviewer", itemId: item.id, ...(rawReview.model ? { model: rawReview.model } : {}), usage: rawReview.usage },
              { ledger, log, ...(deps.now ? { now: deps.now } : {}) }
            );
            reviewCostUsd = cost.usd;
          }
          review = rawReview;
        } catch (err) {
          review = { status: "not_checked", reason: scrub(`reviewer error: ${(err as Error).message}`) };
        }
      }
      const reviewEvidence: ReviewEvidence = {
        status: review.status,
        reason: scrub(review.reason),
        ...(review.file ? { file: scrub(review.file) } : {}),
        ...(review.line !== undefined ? { line: review.line } : {}),
        ...(review.failingInput ? { failingInput: scrub(review.failingInput) } : {}),
        ...(review.model ? { model: review.model } : {}),
        ...(reviewCostUsd !== undefined ? { costUsd: reviewCostUsd } : {})
      };
      const reasons =
        local.reasons.length === 0 && review.status === "object"
          ? [scrub(`reviewer objected (${review.file}:${review.line}, input ${review.failingInput}): ${review.reason}`)]
          : local.reasons;
      return { attempt: n, ...local, review: reviewEvidence, reasons };
    });

  const openPr = (n: number) =>
    step(`pr_${n}`, "opening_pr", async (item) => {
      if (!ran(item, `verify_${n}`) || attemptReasons(item, n).length > 0) return { skipped: `attempt ${n} has no accepted fix` };
      const fixed = ev<FixEvidence>(item, `fix_${n}`)!;
      await github.pushBranch(fixed.worktree, fixed.branch);
      const body = prBody(item, n);
      const existing = await github.findPullRequest(fixed.branch);
      const title =
        item.kind === "incident"
          ? `Sedena: fix ${item.error?.type ?? "error"}: ${item.error?.message ?? ""}`
          : `Sedena sweep: ${diagnosis(ev<DiagnosisEvidence>(item, "investigate")!)}`;
      const pr = existing && existing.state === "open"
        ? await github.updatePullRequestBody(existing.number, body)
        : await github.createPullRequest({ title: scrub(title).slice(0, 120), body, head: fixed.branch, base: await github.defaultBranch() });
      await log.append({ event: existing?.state === "open" ? "pr.updated" : "pr.opened", id: item.id, url: pr.url });
      return { attempt: n, number: pr.number, url: pr.url, created: !(existing && existing.state === "open") };
    });

  const gate = (n: number) =>
    step(`gate_${n}`, "checking_gate", async (item) => {
      const pr = ev<{ number: number; skipped?: string }>(item, `pr_${n}`);
      if (!pr || pr.skipped !== undefined) return { skipped: "no pull request" };
      const sonar = ev<DiagnosisEvidence>(item, "investigate")?.sonar;
      const issue = sonar?.status === "found" ? { key: sonar.issueKey, rule: sonar.ruleKey, file: sonar.file } : undefined;
      const result = await qualityGateCheck(deps.sonar, { pullRequest: pr.number, commit: ev<FixEvidence>(item, `fix_${n}`)!.commit!, ...(issue ? { issue } : {}) }, deps.gate);
      await github.updatePullRequestBody(pr.number, prBody(item, n, result));
      return { attempt: n, qualityGate: result, reasons: result.status === "failed" ? [`check 4 failed: ${result.output}`] : [] };
    });

  const conclude = step("conclude", "concluding", async (item) => {
    const final = ran(item, "fix_2") ? 2 : 1;
    const reasons = attemptReasons(item, final);
    const prs = ATTEMPTS.map((k) => ev<{ number: number; url: string; skipped?: string }>(item, `pr_${k}`)).filter((p) => p !== undefined && p.skipped === undefined);
    const pr = prs.at(-1);
    if (reasons.length === 0 && pr) {
      await ledger.update(item.id, () => ({ prUrl: pr.url }));
      await log.append({ event: "item.pr_opened", id: item.id, attempt: final, url: pr.url });
      return { outcome: "pr_opened", attempt: final, url: pr.url };
    }
    const why = reasons.length > 0 ? reasons : ["no pull request was opened"];
    if (pr) await github.closePullRequest(pr.number);
    await log.append({ event: "item.left_for_you", id: item.id, attempt: final, reasons: why, closedPr: pr?.number ?? null });
    // Not `reasons`: those were recorded as rejections by the steps that found them.
    return { outcome: "left_for_you", attempt: final, because: why, closedPr: pr?.number ?? null };
  });

  return [investigate, ...ATTEMPTS.flatMap((n) => [fix(n), verify(n), openPr(n), gate(n)]), conclude];
}

const diagnosis = (found: DiagnosisEvidence) =>
  found.sonar.status === "found" ? `${found.sonar.ruleKey} in ${found.diagnosis.files.join(", ")}` : `${found.diagnosis.files.join(", ")}`;

export function itemWorkflow(item: Pick<ItemRecord, "id" | "kind">) {
  const args = { arguments: { itemId: item.id } };
  const names = [...(item.kind === "incident" ? ["investigate"] : []), ...ATTEMPTS.flatMap((n) => [`fix_${n}`, `verify_${n}`, `pr_${n}`, `gate_${n}`]), "conclude"];
  return defineWorkflow({
    id: `sedena-${item.kind}`,
    name: item.kind === "incident" ? "Sedena incident: investigate, fix, verify, PR" : "Sedena sweep item: fix, verify, PR",
    steps: [inputStep(), ...names.map((name) => toolStep(name, `item_${name}`, args)), outputStep("final", { inputFrom: "nodes.conclude.content" })]
  }).workflow;
}

/** Runs (or resumes, from Omega's last checkpoint on the item's thread) the item's workflow. */
export async function runItem(itemId: string, deps: ItemDeps): Promise<{ status: string; state: string }> {
  const item = await deps.ledger.get(itemId);
  if (!item) throw new Error(`no ledger item ${itemId}`);
  const checkpointer = createWorkflowCheckpointer({
    store: new FileWorkflowRunStore(runStoreFile(deps.ledger.runsDir)),
    durability: "sync",
    maxCheckpoints: Infinity
  });
  const app = createOmega({ tools: itemTools(deps) });
  const latest = await app.getWorkflowState(itemId, { checkpointer });
  if (latest?.status === "running") {
    await deps.log.append({
      event: "workflow.resumed",
      id: itemId,
      kind: item.kind,
      pid: process.pid,
      checkpointId: latest.checkpointId,
      next: latest.nextNodeIds,
      stepsDone: item.stepsDone
    });
  } else {
    await deps.log.append({ event: "workflow.started", id: itemId, kind: item.kind, pid: process.pid });
  }
  const output = await app.runWorkflow(itemWorkflow(item), {}, { threadId: itemId, checkpointer });
  const after = await deps.ledger.get(itemId);
  await deps.log.append({ event: "workflow.finished", id: itemId, pid: process.pid, status: output.status, state: after?.state });
  return { status: output.status, state: after?.state ?? "unknown" };
}
