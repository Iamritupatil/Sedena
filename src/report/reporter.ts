/**
 * The Reporter (Scriba): every number, check status, rejection, restart and cost figure comes straight from
 * reading the ledger and run log in code, never from a model. An optional Omega model may only phrase a short
 * opening line around those numbers. Writes runs/report-YYYY-MM-DD.md and sends it once to Telegram.
 */
import { mkdir, rename, writeFile } from "node:fs/promises";
import { agent, createOmega, type ModelProvider } from "@future-agi/omega-core";
import { recordCost, summarizeCosts, type CostSummary } from "../cost/meter.ts";
import { Ledger, RunLog, type ItemRecord } from "../ledger/ledger.ts";
import { readRunLog, type LogEntry } from "../resume/analyze.ts";
import { resolveRootDir, resolveWithin, safeBasename } from "../safety/paths.ts";
import { scrub } from "../safety/scrub.ts";
import type { SonarLookup } from "../tools/sonar.ts";
import type { CheckResult, LocalChecks } from "../verify/verifier.ts";
import type { DiagnosisEvidence } from "../workflow/item.ts";
import { sendReportOnce, type TelegramConfig, type TelegramSendResult } from "./telegram.ts";

export interface IncidentSummary {
  readonly id: string;
  readonly what: string;
  readonly errorCount: number;
  readonly sonarNotice?: string;
  readonly proofLine: string;
  readonly prUrl?: string;
}

export interface SweepSummary {
  readonly id: string;
  readonly parentId?: string;
  readonly file: string;
  readonly ruleKey?: string;
  readonly proofLine: string;
  readonly prUrl?: string;
}

export interface LeftItemSummary {
  readonly id: string;
  readonly kind: ItemRecord["kind"];
  readonly state: string;
  readonly reasons: readonly string[];
}

export interface RejectionSummary {
  readonly itemId: string;
  readonly step: string;
  readonly reasons: readonly string[];
}

export interface RestartSummary {
  readonly stoppedPid: number;
  readonly stoppedAt: string;
  readonly resumedPid: number;
  readonly resumedAt: string;
  readonly resumedItems: readonly string[];
  readonly notRepeated: readonly string[];
}

export interface ReportFacts {
  readonly date: string;
  readonly firesPutOut: readonly IncidentSummary[];
  readonly firesPrevented: {
    readonly found: number;
    readonly fixed: readonly SweepSummary[];
  };
  readonly leftForYou: readonly LeftItemSummary[];
  readonly caughtMyself: readonly RejectionSummary[];
  readonly restarts: readonly RestartSummary[];
  readonly cost: CostSummary;
  readonly budgetUsd: number;
  readonly uptimeMs: number;
  readonly activeMs: number;
  readonly idleMs: number;
  readonly heartbeats: number;
  readonly needsYou: {
    readonly prsToApprove: readonly { readonly id: string; readonly url: string }[];
    readonly itemsToInspect: readonly LeftItemSummary[];
  };
}

export interface ReportResult {
  readonly date: string;
  readonly file: string;
  readonly markdown: string;
  readonly facts: ReportFacts;
  readonly telegram: TelegramSendResult;
}

const attemptUsed = (item: ItemRecord) => (item.evidence["fix_2"] && (item.evidence["fix_2"] as { skipped?: string }).skipped === undefined ? 2 : 1);

function checkLabel(name: string, c?: CheckResult): string {
  const status = c?.status === "not_checked" || !c ? "not checked" : c.status;
  return `${name}: ${status}`;
}

function proofLineOf(item: ItemRecord): string {
  const n = attemptUsed(item);
  const ver = item.evidence[`verify_${n}`] as LocalChecks | undefined;
  const gate = item.evidence[`gate_${n}`] as { qualityGate?: CheckResult; skipped?: string } | undefined;
  return [
    checkLabel("test fails on base", ver?.failsOnBase),
    checkLabel("passes on fix", ver?.passesOnFix),
    checkLabel("full suite", ver?.fullSuite),
    checkLabel("SonarQube PR gate", gate?.skipped ? undefined : gate?.qualityGate)
  ].join(" · ");
}

function sonarNoticeOf(item: ItemRecord): string | undefined {
  const inv = item.evidence["investigate"] as DiagnosisEvidence | undefined;
  const sonar: SonarLookup | undefined = inv?.sonar;
  if (sonar?.status !== "found") return undefined;
  return `SonarQube flagged this line ${sonar.createdDaysAgo} day(s) before it broke (${sonar.ruleKey}, issue ${sonar.issueKey})`;
}

function failureReasonsOf(item: ItemRecord): string[] {
  const conclude = item.evidence["conclude"] as { because?: string[] } | undefined;
  if (conclude?.because && conclude.because.length > 0) return conclude.because;
  const lastRejection = item.rejections?.at(-1);
  if (lastRejection && lastRejection.reasons.length > 0) return [...lastRejection.reasons];
  const stepErrors = Object.entries(item.evidence)
    .filter(([k]) => k.endsWith("_error"))
    .map(([, v]) => String(v));
  if (stepErrors.length > 0) return stepErrors;
  if (item.state === "waiting") return ["night budget reached before starting"];
  return [`left in state ${item.state}`];
}

function computeRestarts(entries: readonly LogEntry[], items: readonly ItemRecord[]): RestartSummary[] {
  const starts = entries.filter((e) => e.event === "sedena.started" && typeof e.pid === "number");
  const restarts: RestartSummary[] = [];
  for (let i = 1; i < starts.length; i++) {
    const prev = starts[i - 1]!;
    const curr = starts[i]!;
    const prevEvents = entries.filter((e) => e.pid === prev.pid);
    const stopEvent = prevEvents.find((e) => e.event === "sedena.stopped");
    const stoppedAt = stopEvent?.at ?? prevEvents.at(-1)?.at ?? prev.at;
    const resumedItems = [...new Set(entries.filter((e) => e.pid === curr.pid && (e.event === "workflow.resumed" || e.event === "step.started") && e.id).map((e) => e.id!))];
    const notRepeated: string[] = [];
    for (const item of items) {
      const finishedBefore = entries
        .filter((e) => e.id === item.id && e.pid === prev.pid && e.event === "step.finished" && e.skipped == null && e.step)
        .map((e) => e.step!);
      const startedAfter = new Set(entries.filter((e) => e.id === item.id && e.pid === curr.pid && e.event === "step.started" && e.step).map((e) => e.step!));
      const pr = (item.evidence["pr_2"] as { number?: number } | undefined)?.number ?? (item.evidence["pr_1"] as { number?: number } | undefined)?.number;
      for (const s of finishedBefore) {
        if (!startedAfter.has(s)) {
          notRepeated.push(/^pr_[12]$/.test(s) && pr !== undefined ? `${s} for ${item.id} (PR #${pr} reused)` : `${s} for ${item.id}`);
        }
      }
    }
    restarts.push({
      stoppedPid: prev.pid!,
      stoppedAt,
      resumedPid: curr.pid!,
      resumedAt: curr.at,
      resumedItems,
      notRepeated
    });
  }
  return restarts;
}

function computeTimes(entries: readonly LogEntry[]): { uptimeMs: number; activeMs: number; idleMs: number; heartbeats: number } {
  const heartbeats = entries.filter((e) => e.event === "heartbeat").length;
  const times = entries.map((e) => Date.parse(e.at)).filter((t) => Number.isFinite(t));
  const uptimeMs = times.length >= 2 ? Math.max(0, Math.max(...times) - Math.min(...times)) : 0;

  let activeMs = 0;
  const openStep = new Map<string, number>();
  for (const e of entries) {
    if (!e.id || !e.step) continue;
    const key = `${e.id}:${e.step}`;
    const t = Date.parse(e.at);
    if (!Number.isFinite(t)) continue;
    if (e.event === "step.started") openStep.set(key, t);
    else if ((e.event === "step.finished" || e.event === "step.failed") && openStep.has(key)) {
      activeMs += Math.max(0, t - openStep.get(key)!);
      openStep.delete(key);
    }
  }
  const clampedActive = Math.min(activeMs, uptimeMs || activeMs);
  return { uptimeMs, activeMs: clampedActive, idleMs: Math.max(0, uptimeMs - clampedActive), heartbeats };
}

export async function collectReportFacts(
  runsDir: string,
  options: { readonly date?: string; readonly budgetUsd?: number; readonly now?: () => Date } = {}
): Promise<ReportFacts> {
  const now = options.now?.() ?? new Date();
  const date = options.date ?? now.toISOString().slice(0, 10);
  const [items, entries, cost] = await Promise.all([new Ledger(runsDir).list(), readRunLog(runsDir), summarizeCosts(runsDir)]);

  const firesPutOut: IncidentSummary[] = items
    .filter((i) => i.kind === "incident" && i.state === "pr_opened")
    .map((i) => {
      const notice = sonarNoticeOf(i);
      return {
        id: i.id,
        what: i.error ? `${i.error.type}: ${i.error.message}${i.error.url ? ` on ${i.error.url}` : ""}` : i.id,
        errorCount: i.count ?? 1,
        ...(notice ? { sonarNotice: notice } : {}),
        proofLine: proofLineOf(i),
        ...(i.prUrl ? { prUrl: i.prUrl } : {})
      };
    });

  const sweepItems = items.filter((i) => i.kind === "sweep");
  const fixedSweeps: SweepSummary[] = sweepItems
    .filter((i) => i.state === "pr_opened")
    .map((i) => {
      const inv = i.evidence["investigate"] as DiagnosisEvidence | undefined;
      const ruleKey = inv?.sonar.status === "found" ? inv.sonar.ruleKey : undefined;
      return {
        id: i.id,
        ...(i.parentId ? { parentId: i.parentId } : {}),
        file: inv?.diagnosis.files[0] ?? "?",
        ...(ruleKey ? { ruleKey } : {}),
        proofLine: proofLineOf(i),
        ...(i.prUrl ? { prUrl: i.prUrl } : {})
      };
    });

  const leftForYou: LeftItemSummary[] = items
    .filter((i) => i.state !== "pr_opened")
    .map((i) => ({ id: i.id, kind: i.kind, state: i.state, reasons: failureReasonsOf(i) }));

  const caughtMyself: RejectionSummary[] = items.flatMap((i) =>
    (i.rejections ?? []).map((r) => ({ itemId: i.id, step: r.step, reasons: r.reasons }))
  );

  const restarts = computeRestarts(entries, items);
  const { uptimeMs, activeMs, idleMs, heartbeats } = computeTimes(entries);
  const prsToApprove = items.filter((i) => i.state === "pr_opened" && i.prUrl).map((i) => ({ id: i.id, url: i.prUrl! }));

  return {
    date,
    firesPutOut,
    firesPrevented: { found: sweepItems.length, fixed: fixedSweeps },
    leftForYou,
    caughtMyself,
    restarts,
    cost,
    budgetUsd: options.budgetUsd ?? 3,
    uptimeMs,
    activeMs,
    idleMs,
    heartbeats,
    needsYou: { prsToApprove, itemsToInspect: leftForYou }
  };
}

const fmtDuration = (ms: number) => {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
};

export function renderReportMarkdown(facts: ReportFacts, lead?: string): string {
  const lines: string[] = [`# Sedena Night Report — ${facts.date}`];
  if (lead) lines.push("", scrub(lead.trim()));

  lines.push("", `## 🔥 Fires put out (${facts.firesPutOut.length})`);
  if (facts.firesPutOut.length === 0) {
    lines.push("- None.");
  } else {
    for (const f of facts.firesPutOut) {
      lines.push(`- **${f.id}**: ${f.what} (${f.errorCount} error(s))`);
      if (f.sonarNotice) lines.push(`  - ${f.sonarNotice}`);
      lines.push(`  - Proof: ${f.proofLine}`);
      if (f.prUrl) lines.push(`  - PR: ${f.prUrl}`);
    }
  }

  lines.push("", `## 🛡️ Fires prevented (${facts.firesPrevented.fixed.length} of ${facts.firesPrevented.found} found)`);
  if (facts.firesPrevented.fixed.length === 0) {
    lines.push(facts.firesPrevented.found === 0 ? "- None." : `- 0 fixed out of ${facts.firesPrevented.found} sibling issue(s) queued.`);
  } else {
    for (const s of facts.firesPrevented.fixed) {
      lines.push(`- **${s.id}** (${s.file}${s.ruleKey ? `, ${s.ruleKey}` : ""})`);
      lines.push(`  - Proof: ${s.proofLine}`);
      if (s.prUrl) lines.push(`  - PR: ${s.prUrl}`);
    }
  }

  lines.push("", `## 🙋 Left for you (${facts.leftForYou.length})`);
  if (facts.leftForYou.length === 0) {
    lines.push("- None.");
  } else {
    for (const item of facts.leftForYou) {
      lines.push(`- **${item.id}** (${item.kind}, ${item.state}): ${item.reasons.join("; ")}`);
    }
  }

  lines.push("", `## 🕵️ Caught myself (${facts.caughtMyself.length})`);
  if (facts.caughtMyself.length === 0) {
    lines.push("- No fixes rejected.");
  } else {
    for (const r of facts.caughtMyself) {
      lines.push(`- **${r.itemId}** (${r.step}): ${r.reasons.join("; ")}`);
    }
  }

  lines.push("", `## 🔌 Restarts (${facts.restarts.length})`);
  if (facts.restarts.length === 0) {
    lines.push("- None (single uninterrupted run).");
  } else {
    for (const r of facts.restarts) {
      lines.push(`- Stopped pid ${r.stoppedPid} at ${r.stoppedAt}, resumed pid ${r.resumedPid} at ${r.resumedAt} (resumed: ${r.resumedItems.join(", ") || "none"})`);
      if (r.notRepeated.length > 0) lines.push(`  - Not repeated: ${r.notRepeated.join("; ")}`);
    }
  }

  lines.push("", "## 💸 Cost and idle time");
  lines.push(`- Total spend: $${facts.cost.totalUsd.toFixed(4)} / $${facts.budgetUsd.toFixed(2)} budget (${facts.cost.calls} model call(s): investigator $${facts.cost.byWho.investigator.toFixed(4)}, fixer $${facts.cost.byWho.fixer.toFixed(4)}, reporter $${facts.cost.byWho.reporter.toFixed(4)})`);
  lines.push(`- Uptime: ${fmtDuration(facts.uptimeMs)} (active ${fmtDuration(facts.activeMs)}, idle ${fmtDuration(facts.idleMs)}, ${facts.heartbeats} heartbeat(s))`);

  lines.push("", "## 👉 Needs you");
  if (facts.needsYou.prsToApprove.length === 0 && facts.needsYou.itemsToInspect.length === 0) {
    lines.push("- Nothing waiting for you.");
  } else {
    for (const pr of facts.needsYou.prsToApprove) lines.push(`- Approve PR for **${pr.id}**: ${pr.url}`);
    for (const item of facts.needsYou.itemsToInspect) lines.push(`- Look at **${item.id}** (${item.state}): ${item.reasons.join("; ")}`);
  }

  return `${scrub(lines.join("\n"))}\n`;
}

async function phraseLead(model: ModelProvider, facts: ReportFacts, runsDir: string, ledger: Ledger, log: RunLog): Promise<string | undefined> {
  const scriba = agent({
    id: "reporter",
    name: "Scriba",
    instructions:
      "You are Scriba, writing a two-sentence morning summary of Sedena's night shift. State only the exact counts and facts given in JSON. Never invent or alter any number, status, or link. Do not state a dollar spend (the Cost section lists exact total spend including this report call).",
    model: model.id
  });
  const app = createOmega({ providers: [model], agents: [scriba] });
  const payload = {
    date: facts.date,
    firesPutOut: facts.firesPutOut.length,
    firesPrevented: facts.firesPrevented.fixed.length,
    siblingsFound: facts.firesPrevented.found,
    leftForYou: facts.leftForYou.length,
    rejections: facts.caughtMyself.length,
    restarts: facts.restarts.length
  };
  const out = await app.run("reporter", `Summarize these exact night-shift numbers in 1-2 short sentences without stating a dollar spend:\n${JSON.stringify(payload)}`);
  await recordCost(runsDir, { who: "reporter", model: model.id, usage: out.usage }, { ledger, log });
  return typeof out.content === "string" && out.content.trim() ? out.content.trim() : undefined;
}

export const reportFileFor = (runsDir: string, date: string) =>
  resolveWithin(resolveRootDir(runsDir), `report-${safeBasename(date)}.md`);

export async function generateReport(
  runsDir: string,
  options: {
    readonly date?: string;
    readonly budgetUsd?: number;
    readonly model?: ModelProvider;
    readonly telegram?: TelegramConfig;
    readonly reportUrl?: string;
    readonly ingestPort?: number;
    readonly now?: () => Date;
  } = {}
): Promise<ReportResult> {
  const safeRunsDir = resolveRootDir(runsDir);
  const ledger = new Ledger(safeRunsDir, options.now);
  const log = new RunLog(safeRunsDir, options.now);
  let facts = await collectReportFacts(safeRunsDir, options);
  let lead: string | undefined;
  if (options.model) {
    try {
      lead = await phraseLead(options.model, facts, safeRunsDir, ledger, log);
      facts = await collectReportFacts(safeRunsDir, options);
    } catch {
      lead = undefined;
    }
  }
  const markdown = renderReportMarkdown(facts, lead);
  const fileName = `report-${safeBasename(facts.date)}.md`;
  const file = resolveWithin(safeRunsDir, fileName);
  await mkdir(safeRunsDir, { recursive: true });
  const tmp = resolveWithin(safeRunsDir, `${fileName}.${process.pid}.${Date.now()}.tmp`);
  await writeFile(tmp, markdown);
  await rename(tmp, file);

  const reportUrl = options.reportUrl ?? `http://localhost:${options.ingestPort ?? 8787}/report`;
  const telegramText = `📜 ACTA DIURNA · ${facts.date}\n${reportUrl}\n\n${markdown}`;
  const telegram = await sendReportOnce(safeRunsDir, facts.date, file, telegramText, options.telegram, { log, ...(options.now ? { now: options.now } : {}) });
  return { date: facts.date, file, markdown, facts, telegram };
}
