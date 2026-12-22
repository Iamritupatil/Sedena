/**
 * Verifies the SHA-256 hash chain on runs/night-*.jsonl (backwards-compatible with older unhashed prefix lines)
 * and summarizes real shift metrics computed strictly from the run log and ledger.
 */
import { readdir, readFile } from "node:fs/promises";
import { collectReportFacts, itemsFromRunLog } from "../report/reporter.ts";
import { readRunLog } from "../resume/analyze.ts";
import { resolveDirEntry, resolveRootDir } from "../safety/paths.ts";
import type { CheckResult } from "../verify/verifier.ts";
import { computeLogEntryHash, GENESIS_HASH, Ledger, type ItemRecord } from "./ledger.ts";

export interface LogVerification {
  readonly ok: boolean;
  readonly files: readonly string[];
  readonly totalLines: number;
  readonly hashedLines: number;
  readonly legacyLines: number;
  readonly errors: readonly string[];
}

export interface LogScorecard {
  readonly verification: LogVerification;
  readonly uptimeMs: number;
  readonly activeMs: number;
  readonly idleMs: number;
  readonly heartbeats: number;
  readonly restarts: number;
  readonly totalRawErrors: number;
  readonly uniqueIncidents: number;
  readonly dedupPct: number;
  readonly prsOpened: number;
  readonly check4Passed: number;
  readonly check4Failed: number;
  readonly check4NotChecked: number;
  readonly siblingsFound: number;
  readonly siblingsFixed: number;
  readonly rejections: number;
  readonly antiCheatCatches: number;
  readonly leftForYouCount: number;
  readonly unfinishedCount: number;
  readonly totalSpendUsd: number;
  readonly budgetUsd: number;
  readonly costPerIncidentUsd: number;
}

interface FileCheckResult {
  readonly totalLines: number;
  readonly hashedLines: number;
  readonly legacyLines: number;
  readonly errors: string[];
}

function verifyLogFile(fileName: string, content: string): FileCheckResult {
  const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
  let totalLines = 0;
  let hashedLines = 0;
  let legacyLines = 0;
  let seenHash = false;
  let expectedPrevHash = GENESIS_HASH;
  const errors: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    totalLines++;
    const loc = `${fileName}:${i + 1}`;
    let parsed: Record<string, unknown>;
    try {
      const raw = JSON.parse(lines[i]!) as unknown;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        errors.push(`${loc}: entry is not a JSON object`);
        continue;
      }
      parsed = raw as Record<string, unknown>;
    } catch {
      errors.push(`${loc}: invalid JSON`);
      continue;
    }

    const hasHash = typeof parsed["hash"] === "string";
    const hasPrev = typeof parsed["prevHash"] === "string";
    if (!hasHash && !hasPrev) {
      if (seenHash) errors.push(`${loc}: unhashed line after hash chain started`);
      else legacyLines++;
      continue;
    }
    if (!hasHash || !hasPrev) {
      errors.push(`${loc}: incomplete hash chain fields`);
      continue;
    }

    seenHash = true;
    const prevHash = parsed["prevHash"] as string;
    const hash = parsed["hash"] as string;
    if (prevHash !== expectedPrevHash) {
      errors.push(`${loc}: prevHash mismatch (line removed or reordered)`);
    }
    const { hash: _h, ...entryWithoutHash } = parsed;
    const expectedHash = computeLogEntryHash(entryWithoutHash);
    if (hash !== expectedHash) {
      errors.push(`${loc}: hash mismatch (line modified)`);
    }
    expectedPrevHash = hash;
    hashedLines++;
  }

  return { totalLines, hashedLines, legacyLines, errors };
}

export async function verifyLogChain(runsDir: string): Promise<LogVerification> {
  const safeRunsDir = resolveRootDir(runsDir);
  let dirEntries: string[];
  try {
    dirEntries = await readdir(safeRunsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: false, files: [], totalLines: 0, hashedLines: 0, legacyLines: 0, errors: [`runs directory not found: ${runsDir}`] };
    }
    throw err;
  }
  const names = dirEntries.filter((n) => /^night-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort((a, b) => a.localeCompare(b));

  let totalLines = 0;
  let hashedLines = 0;
  let legacyLines = 0;
  const errors: string[] = [];

  for (const name of names) {
    const res = verifyLogFile(name, await readFile(resolveDirEntry(safeRunsDir, name, dirEntries), "utf8"));
    totalLines += res.totalLines;
    hashedLines += res.hashedLines;
    legacyLines += res.legacyLines;
    errors.push(...res.errors);
  }

  return { ok: errors.length === 0, files: names, totalLines, hashedLines, legacyLines, errors };
}

function hasOpenPr(item: ItemRecord): boolean {
  if (item.state === "left_for_you" || item.state === "failed") return false;
  if (item.prUrl) return true;
  for (const key of ["pr_2", "pr_1"]) {
    const pr = item.evidence[key] as { url?: string; skipped?: string } | undefined;
    if (pr?.url && pr.skipped === undefined) return true;
  }
  return false;
}

function check4StatusOf(item: ItemRecord): CheckResult["status"] {
  const fix2 = item.evidence["fix_2"] as { skipped?: string } | undefined;
  const attempt = fix2 && fix2.skipped === undefined ? 2 : 1;
  const gate = item.evidence[`gate_${attempt}`] as { qualityGate?: CheckResult; skipped?: string } | undefined;
  if (!gate || gate.skipped !== undefined || !gate.qualityGate) return "not_checked";
  return gate.qualityGate.status;
}

export async function collectScorecard(runsDir: string, budgetUsd = 3): Promise<LogScorecard> {
  const [verification, facts, ledgerItems, entries] = await Promise.all([
    verifyLogChain(runsDir),
    collectReportFacts(runsDir, { budgetUsd }),
    new Ledger(runsDir).list(),
    readRunLog(runsDir)
  ]);
  const items = ledgerItems.length > 0 ? ledgerItems : itemsFromRunLog(entries);

  const incidents = items.filter((i) => i.kind === "incident");
  const uniqueIncidents = incidents.length;
  const totalRawErrors = incidents.reduce((sum, i) => sum + (i.count ?? 1), 0);
  const dedupPct = totalRawErrors > 0 ? ((totalRawErrors - uniqueIncidents) / totalRawErrors) * 100 : 0;

  let check4Passed = 0;
  let check4Failed = 0;
  let check4NotChecked = 0;
  for (const item of items) {
    const st = check4StatusOf(item);
    if (st === "passed") check4Passed++;
    else if (st === "failed") check4Failed++;
    else check4NotChecked++;
  }

  const prsOpened = items.filter((i) => i.state === "pr_opened" || i.state === "pr_merged" || hasOpenPr(i)).length;
  const rejections = facts.caughtMyself.length;
  const antiCheatCatches = facts.caughtMyself.filter((r) => r.reasons.some((msg) => msg.includes("anti-cheat"))).length;
  const leftForYouCount = items.filter((i) => i.state === "left_for_you" || i.state === "left_for_human").length;
  const unfinishedCount = items.filter(
    (i) => i.state !== "pr_opened" && i.state !== "pr_merged" && i.state !== "left_for_you" && i.state !== "left_for_human" && i.state !== "failed"
  ).length;
  const totalSpendUsd = facts.cost.totalUsd;
  const costPerIncidentUsd = uniqueIncidents > 0 ? totalSpendUsd / uniqueIncidents : 0;

  return {
    verification,
    uptimeMs: facts.uptimeMs,
    activeMs: facts.activeMs,
    idleMs: facts.idleMs,
    heartbeats: facts.heartbeats,
    restarts: facts.restarts.length,
    totalRawErrors,
    uniqueIncidents,
    dedupPct,
    prsOpened,
    check4Passed,
    check4Failed,
    check4NotChecked,
    siblingsFound: facts.firesPrevented.found,
    siblingsFixed: facts.firesPrevented.fixed.length,
    rejections,
    antiCheatCatches,
    leftForYouCount,
    unfinishedCount,
    totalSpendUsd,
    budgetUsd,
    costPerIncidentUsd
  };
}

function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

export function formatVerifyLog(s: LogScorecard): string {
  const v = s.verification;
  const statusLabel = v.ok ? "OK" : "FAILED";
  const lines = [
    `sedena verify-log: ${statusLabel} (${v.files.length} file(s), ${v.totalLines} line(s): ${v.hashedLines} hashed, ${v.legacyLines} legacy)`
  ];
  for (const err of v.errors) lines.push(`  ERROR: ${err}`);
  lines.push(
    `  uptime:       ${fmtDuration(s.uptimeMs)} (active ${fmtDuration(s.activeMs)}, idle ${fmtDuration(s.idleMs)})`,
    `  heartbeats:   ${s.heartbeats} | restarts: ${s.restarts}`,
    `  errors:       ${s.totalRawErrors} raw -> ${s.uniqueIncidents} unique incident(s) (dedup ${s.dedupPct.toFixed(1)}%)`,
    `  PRs opened:   ${s.prsOpened} | Check 4: passed=${s.check4Passed}, failed=${s.check4Failed}, not_checked=${s.check4NotChecked}`,
    `  siblings:     ${s.siblingsFixed} fixed / ${s.siblingsFound} found`,
    `  rejections:   ${s.rejections} (anti-cheat: ${s.antiCheatCatches}) | left_for_you: ${s.leftForYouCount} (unfinished: ${s.unfinishedCount})`,
    `  spend:        $${s.totalSpendUsd.toFixed(4)} / $${s.budgetUsd.toFixed(2)} budget ($${s.costPerIncidentUsd.toFixed(4)} / incident)`
  );
  return lines.join("\n");
}
