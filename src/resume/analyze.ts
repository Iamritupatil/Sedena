/**
 * Reads the ledger and run log after a crash-and-restart and reports, per item, what was already done and skipped,
 * what resumed and at which step, and which finished steps were NOT repeated.
 */
import { readdir, readFile } from "node:fs/promises";
import { Ledger, type ItemRecord } from "../ledger/ledger.ts";
import { resolveDirEntry, resolveRootDir } from "../safety/paths.ts";

export interface LogEntry {
  readonly at: string;
  readonly event: string;
  readonly id?: string;
  readonly step?: string;
  readonly pid?: number;
  readonly skipped?: string | null;
  readonly next?: readonly string[];
  readonly url?: string;
  readonly [key: string]: unknown;
}

export interface ItemResumeSummary {
  readonly id: string;
  readonly kind: ItemRecord["kind"];
  readonly state: string;
  readonly verdict: "skipped_done" | "resumed" | "ran_after_restart" | "unfinished";
  readonly resumedAt?: string;
  readonly notRepeated: readonly string[];
  readonly repeatedFinished: readonly string[];
  readonly prNumber?: number;
}

export interface ResumeAnalysis {
  readonly pids: readonly number[];
  readonly items: readonly ItemResumeSummary[];
  readonly duplicatePrs: readonly string[];
  readonly pass: boolean;
  readonly failures: readonly string[];
}

export async function readRunLog(runsDir: string): Promise<LogEntry[]> {
  const safeRunsDir = resolveRootDir(runsDir);
  let dirEntries: string[];
  try {
    dirEntries = await readdir(safeRunsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const names = dirEntries.filter((n) => /^night-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort((a, b) => a.localeCompare(b));
  const entries: LogEntry[] = [];
  for (const name of names) {
    const text = await readFile(resolveDirEntry(safeRunsDir, name, dirEntries), "utf8");
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) entries.push(JSON.parse(line) as LogEntry);
    }
  }
  return entries;
}

function prNumberOf(item: ItemRecord): number | undefined {
  for (const k of ["pr_2", "pr_1"]) {
    const pr = item.evidence[k] as { number?: number; skipped?: string } | undefined;
    if (pr?.number !== undefined && pr.skipped === undefined) return pr.number;
  }
  return undefined;
}

export async function analyzeResume(runsDir: string): Promise<ResumeAnalysis> {
  const items = await new Ledger(runsDir).list();
  const entries = await readRunLog(runsDir);

  const pids: number[] = [];
  for (const e of entries) {
    if (e.event === "sedena.started" && typeof e.pid === "number" && !pids.includes(e.pid)) pids.push(e.pid);
  }
  const firstPid = pids[0];
  const lastPid = pids.at(-1);

  const duplicatePrs: string[] = [];
  const summaries: ItemResumeSummary[] = [];
  const failures: string[] = [];

  for (const item of items) {
    const itemEntries = entries.filter((e) => e.id === item.id);
    const prOpenedCount = itemEntries.filter((e) => e.event === "pr.opened").length;
    if (prOpenedCount > 1) duplicatePrs.push(`${item.id} opened ${prOpenedCount} PRs`);

    const finishedBefore = new Set(
      itemEntries.filter((e) => e.event === "step.finished" && e.pid === firstPid && e.skipped == null && e.step).map((e) => e.step!)
    );
    const startedAfter = itemEntries.filter((e) => e.event === "step.started" && e.pid !== undefined && e.pid !== firstPid && e.step);
    const startedStepsAfter = new Set(startedAfter.map((e) => e.step!));
    const repeatedFinished = [...finishedBefore].filter((s) => startedStepsAfter.has(s));
    const prNum = prNumberOf(item);
    const notRepeated = [...finishedBefore]
      .filter((s) => !startedStepsAfter.has(s))
      .map((s) => (/^pr_[12]$/.test(s) && prNum !== undefined ? `${s} for ${item.id}: not re-run, PR #${prNum} reused` : `${s} for ${item.id}: not re-run`));

    const resumedEvent = itemEntries.find((e) => e.event === "workflow.resumed" && e.pid === lastPid);
    const startedBefore = itemEntries.some((e) => e.event === "step.started" && e.pid === firstPid);
    const finishedWorkflowBefore = itemEntries.some((e) => e.event === "workflow.finished" && e.pid === firstPid);
    const resumedAt = resumedEvent?.next?.[0] ?? startedAfter[0]?.step;

    let verdict: ItemResumeSummary["verdict"];
    if (item.state !== "pr_opened" && item.state !== "left_for_you" && item.state !== "failed") {
      verdict = "unfinished";
      failures.push(`${item.id} did not finish (state ${item.state})`);
    } else if (finishedWorkflowBefore && startedAfter.length === 0) {
      verdict = "skipped_done";
    } else if (startedBefore && (resumedEvent !== undefined || startedAfter.length > 0)) {
      verdict = "resumed";
    } else {
      verdict = "ran_after_restart";
    }

    if (repeatedFinished.length > 0) failures.push(`${item.id} repeated finished step(s): ${repeatedFinished.join(", ")}`);
    summaries.push({
      id: item.id,
      kind: item.kind,
      state: item.state,
      verdict,
      ...(resumedAt ? { resumedAt } : {}),
      notRepeated,
      repeatedFinished,
      ...(prNum !== undefined ? { prNumber: prNum } : {})
    });
  }

  if (pids.length < 2) failures.push(`expected at least 2 sedena runs in the log, found ${pids.length}`);
  if (!summaries.some((s) => s.kind === "sweep" && s.verdict === "resumed")) {
    failures.push("expected at least one sweep item to resume after the kill");
  }
  if (duplicatePrs.length > 0) failures.push(`duplicate PRs: ${duplicatePrs.join("; ")}`);

  return { pids, items: summaries, duplicatePrs, pass: failures.length === 0, failures };
}

export function formatResumeAnalysis(analysis: ResumeAnalysis): string[] {
  const lines = [`pull-the-plug: runs seen pids=[${analysis.pids.join(", ")}]`];
  for (const s of analysis.items) {
    if (s.verdict === "skipped_done") {
      lines.push(`  ${s.id} (${s.kind}): finished before kill (state ${s.state}), skipped on restart`);
    } else if (s.verdict === "resumed") {
      lines.push(`  ${s.id} (${s.kind}): resumed at ${s.resumedAt ?? "?"} -> ${s.state}${s.prNumber ? ` (PR #${s.prNumber})` : ""}`);
      for (const note of s.notRepeated) lines.push(`    - ${note}`);
    } else {
      lines.push(`  ${s.id} (${s.kind}): ${s.verdict} (${s.state})`);
    }
  }
  for (const f of analysis.failures) lines.push(`  FAIL: ${f}`);
  lines.push(analysis.pass ? "pull-the-plug: PASS - nothing repeated, 0 duplicate PRs" : "pull-the-plug: FAILED");
  return lines;
}
