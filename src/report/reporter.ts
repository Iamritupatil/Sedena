/**
 * The Reporter (Scriba): every number, check status, rejection, restart and cost figure comes straight from
 * reading the ledger and run log in code, never from a model. An optional Omega model may only phrase a short
 * opening line around those numbers. Writes runs/report-YYYY-MM-DD.md and sends it once to Telegram.
 */
import { mkdir, rename, writeFile } from "node:fs/promises";
import { agent, createOmega, type ModelProvider } from "@future-agi/omega-core";
import { recordCost, summarizeCosts, type CostActor, type CostEntry, type CostSummary } from "../cost/meter.ts";
import { Ledger, RunLog, type ItemRecord } from "../ledger/ledger.ts";
import { readRunLog, type LogEntry } from "../resume/analyze.ts";
import { resolveRootDir, resolveWithin, safeBasename } from "../safety/paths.ts";
import { scrub } from "../safety/scrub.ts";
import type { SonarLookup } from "../tools/sonar.ts";
import type { CheckResult, LocalChecks } from "../verify/verifier.ts";
import type { DiagnosisEvidence, ReviewEvidence } from "../workflow/item.ts";
import { sendReportOnce, type TelegramConfig, type TelegramSendResult } from "./telegram.ts";

export interface IncidentSummary {
  readonly id: string;
  readonly state: string;
  readonly what: string;
  readonly errorCount: number;
  readonly sonarNotice?: string;
  readonly proofLine: string;
  readonly prUrl?: string;
}

export interface SweepSummary {
  readonly id: string;
  readonly state: string;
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
  readonly prUrl?: string;
}

export interface NotCheckedItemSummary {
  readonly id: string;
  readonly kind: ItemRecord["kind"];
  readonly state: string;
  readonly reasons: readonly string[];
  readonly prUrl?: string;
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
  readonly shiftWindow: string;
  readonly firesPutOut: readonly IncidentSummary[];
  readonly firesPrevented: {
    readonly found: number;
    readonly fixed: readonly SweepSummary[];
  };
  readonly notCheckedFixes: readonly NotCheckedItemSummary[];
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

export function itemPrUrlOf(item: ItemRecord): string | undefined {
  if (item.prUrl) return item.prUrl;
  for (const key of ["pr_2", "pr_1"]) {
    const pr = item.evidence[key] as { url?: string; skipped?: string } | undefined;
    if (pr?.url && pr.skipped === undefined) return pr.url;
  }
  return undefined;
}

export function notCheckedReasonsOf(item: ItemRecord): string[] {
  const n = attemptUsed(item);
  const ver = item.evidence[`verify_${n}`] as LocalChecks | undefined;
  const gate = item.evidence[`gate_${n}`] as { qualityGate?: CheckResult; skipped?: string } | undefined;
  const reasons: string[] = [];
  const add = (label: string, check?: CheckResult) => {
    if (check?.status !== "not_checked") return;
    const detail = check.output?.trim();
    reasons.push(detail ? `${label} not checked (${detail})` : `${label} not checked`);
  };
  add("test fails on base", ver?.failsOnBase);
  add("passes on fix", ver?.passesOnFix);
  add("full suite", ver?.fullSuite);
  if (gate?.skipped) {
    reasons.push(`SonarQube PR gate not checked (${gate.skipped})`);
  } else {
    add("SonarQube PR gate", gate?.qualityGate);
  }
  return reasons;
}

const NO_ORIGINAL_SONAR_OUTPUT = "quality gate OK, but there is no original SonarQube issue to confirm gone";
export const NO_ORIGINAL_SONAR_PLAIN =
  "SonarQube's gate passed, but it had never flagged this line, so I could not prove the original problem is gone. I left it for you.";

export function plainNotCheckedReason(reason: string): string {
  if (reason === NO_ORIGINAL_SONAR_OUTPUT || reason === `SonarQube PR gate not checked (${NO_ORIGINAL_SONAR_OUTPUT})`) {
    return NO_ORIGINAL_SONAR_PLAIN;
  }
  return reason;
}

function checkLabel(name: string, c?: CheckResult): string {
  const status = c?.status === "not_checked" || !c ? "not checked" : c.status;
  return `${name}: ${status}`;
}

function proofLineOf(item: ItemRecord): string {
  const n = attemptUsed(item);
  const ver = item.evidence[`verify_${n}`] as (LocalChecks & { review?: ReviewEvidence }) | undefined;
  const gate = item.evidence[`gate_${n}`] as { qualityGate?: CheckResult; skipped?: string } | undefined;
  const parts = [
    checkLabel("test fails on base", ver?.failsOnBase),
    checkLabel("passes on fix", ver?.passesOnFix),
    checkLabel("full suite", ver?.fullSuite),
    checkLabel("SonarQube PR gate", gate?.skipped ? undefined : gate?.qualityGate)
  ];
  if (ver?.review) {
    parts.push(`review: ${ver.review.status === "not_checked" ? "not checked" : ver.review.status}`);
  }
  return parts.join(" · ");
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
  const itemById = new Map(items.map((item) => [item.id, item]));
  const starts: Array<{ entry: LogEntry; index: number }> = [];
  for (let idx = 0; idx < entries.length; idx++) {
    const e = entries[idx]!;
    if (e.event === "sedena.started" && typeof e.pid === "number") {
      starts.push({ entry: e, index: idx });
    }
  }
  const restarts: RestartSummary[] = [];
  for (let i = 1; i < starts.length; i++) {
    const prev = starts[i - 1]!;
    const curr = starts[i]!;
    let stopIdx = curr.index - 1;
    let stoppedAt: string | undefined;
    for (let idx = prev.index + 1; idx < curr.index; idx++) {
      const e = entries[idx]!;
      if (e.event === "sedena.stopped" && e.pid === prev.entry.pid) {
        stopIdx = idx;
        stoppedAt = e.at;
        break;
      }
    }
    if (!stoppedAt) {
      for (let idx = curr.index - 1; idx >= prev.index; idx--) {
        if (entries[idx]!.pid === prev.entry.pid) {
          stoppedAt = entries[idx]!.at;
          break;
        }
      }
      stoppedAt ??= prev.entry.at;
    }

    const openBeforeStop = new Set<string>();
    const finishedStepsBefore = new Map<string, string[]>();
    for (let idx = 0; idx <= stopIdx; idx++) {
      const e = entries[idx]!;
      const id = typeof e.id === "string" ? e.id : undefined;
      if (!id) continue;
      if (
        e.event === "incident.opened" ||
        e.event === "sweep.queued" ||
        e.event === "workflow.started" ||
        e.event === "workflow.resumed" ||
        e.event === "step.started"
      ) {
        openBeforeStop.add(id);
      } else if (e.event === "court.fix_all") {
        openBeforeStop.add(id);
        finishedStepsBefore.delete(id);
      } else if (
        e.event === "workflow.finished" ||
        e.event === "item.pr_opened" ||
        e.event === "item.left_for_you" ||
        e.event === "court.pr_merged" ||
        e.event === "court.left_for_human"
      ) {
        openBeforeStop.delete(id);
      } else if (e.event === "step.finished" && e.skipped == null && e.step) {
        const list = finishedStepsBefore.get(id) ?? [];
        if (!list.includes(e.step)) list.push(e.step);
        finishedStepsBefore.set(id, list);
      }
    }

    const resumedItems = [...openBeforeStop];
    const nextStopIdx = i + 1 < starts.length ? starts[i + 1]!.index : entries.length;
    const notRepeated: string[] = [];
    for (const id of resumedItems) {
      const item = itemById.get(id);
      const startedAfter = new Set(
        entries
          .slice(curr.index, nextStopIdx)
          .filter((e) => e.id === id && e.pid === curr.entry.pid && e.event === "step.started" && e.step)
          .map((e) => e.step!)
      );
      const pr = item
        ? ((item.evidence["pr_2"] as { number?: number } | undefined)?.number ??
          (item.evidence["pr_1"] as { number?: number } | undefined)?.number)
        : undefined;
      for (const s of finishedStepsBefore.get(id) ?? []) {
        if (!startedAfter.has(s)) {
          notRepeated.push(/^pr_[12]$/.test(s) && pr !== undefined ? `${s} for ${id} (PR #${pr} reused)` : `${s} for ${id}`);
        }
      }
    }

    restarts.push({
      stoppedPid: prev.entry.pid!,
      stoppedAt,
      resumedPid: curr.entry.pid!,
      resumedAt: curr.entry.at,
      resumedItems,
      notRepeated
    });
  }
  return restarts;
}

function computeUptimeMs(entries: readonly LogEntry[]): number {
  let uptimeMs = 0;
  let sessionStart: number | null = null;
  let lastInSession: number | null = null;
  let hasStarts = false;

  for (const e of entries) {
    const t = Date.parse(e.at);
    if (!Number.isFinite(t)) continue;
    if (e.event === "sedena.started") {
      hasStarts = true;
      if (sessionStart !== null && lastInSession !== null) {
        uptimeMs += Math.max(0, lastInSession - sessionStart);
      }
      sessionStart = t;
      lastInSession = t;
    } else if (e.event === "sedena.stopped") {
      if (sessionStart !== null) {
        uptimeMs += Math.max(0, t - sessionStart);
        sessionStart = null;
        lastInSession = null;
      }
    } else if (sessionStart !== null) {
      lastInSession = Math.max(lastInSession ?? t, t);
    }
  }
  if (sessionStart !== null && lastInSession !== null) {
    uptimeMs += Math.max(0, lastInSession - sessionStart);
  }
  if (hasStarts) return uptimeMs;

  const times = entries.map((e) => Date.parse(e.at)).filter((t) => Number.isFinite(t));
  return times.length >= 2 ? Math.max(0, Math.max(...times) - Math.min(...times)) : 0;
}

function computeTimes(entries: readonly LogEntry[]): { uptimeMs: number; activeMs: number; idleMs: number; heartbeats: number } {
  const heartbeats = entries.filter((e) => e.event === "heartbeat").length;
  const uptimeMs = computeUptimeMs(entries);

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

export function summarizeCostsFromLog(entries: readonly LogEntry[]): CostSummary {
  const costEntries: CostEntry[] = [];
  const byWho: Record<CostActor, number> = { investigator: 0, fixer: 0, reviewer: 0, reporter: 0 };
  let totalUsd = 0;
  for (const e of entries) {
    if (e.event !== "cost.recorded" || typeof e["usd"] !== "number") continue;
    const who =
      e["who"] === "investigator" || e["who"] === "fixer" || e["who"] === "reviewer" || e["who"] === "reporter" ? e["who"] : "fixer";
    const usd = e["usd"];
    const source = e["source"] === "reported" || e["source"] === "omega_price_table" ? e["source"] : "unknown";
    costEntries.push({
      at: e.at,
      who,
      ...(typeof e.id === "string" ? { itemId: e.id } : {}),
      usd,
      source
    });
    totalUsd += usd;
    byWho[who] += usd;
  }
  return {
    totalUsd: Number(totalUsd.toFixed(6)),
    byWho: {
      investigator: Number(byWho.investigator.toFixed(6)),
      fixer: Number(byWho.fixer.toFixed(6)),
      reviewer: Number(byWho.reviewer.toFixed(6)),
      reporter: Number(byWho.reporter.toFixed(6))
    },
    calls: costEntries.length,
    entries: costEntries
  };
}

export function itemsFromRunLog(entries: readonly LogEntry[]): ItemRecord[] {
  interface MutableItem {
    id: string;
    kind: ItemRecord["kind"];
    state: string;
    stepsDone: string[];
    evidence: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
    count: number;
    error?: ItemRecord["error"];
    prUrl?: string;
    costUsd: number;
    parentId?: string;
    issueKey?: string;
    rejections: Array<{ step: string; reasons: string[]; at: string }>;
  }
  const map = new Map<string, MutableItem>();
  const inferKind = (id: string): ItemRecord["kind"] => (id.includes("-sweep-") ? "sweep" : "incident");
  const ensure = (id: string, kind: ItemRecord["kind"], at: string): MutableItem => {
    let item = map.get(id);
    if (!item) {
      item = { id, kind, state: "open", stepsDone: [], evidence: {}, createdAt: at, updatedAt: at, count: 1, costUsd: 0, rejections: [] };
      map.set(id, item);
    } else {
      item.updatedAt = at;
    }
    return item;
  };

  for (const e of entries) {
    const id = typeof e.id === "string" ? e.id : undefined;
    if (!id) continue;
    const item = ensure(id, e.event === "sweep.queued" || e["kind"] === "sweep" ? "sweep" : inferKind(id), e.at);
    if (e.event === "incident.opened") {
      item.error = {
        type: String(e["type"] ?? "Error"),
        message: String(e["message"] ?? ""),
        stack: "",
        service: "unknown"
      };
    } else if (e.event === "incident.repeat") {
      const nextCount = typeof e["count"] === "number" ? e["count"] : item.count + 1;
      item.count = Math.max(item.count, nextCount);
    } else if (e.event === "sweep.queued") {
      if (typeof e["parent"] === "string") item.parentId = e["parent"];
      if (typeof e["issue"] === "string") item.issueKey = e["issue"];
      const file = typeof e["file"] === "string" ? e["file"] : "";
      const rule = typeof e["rule"] === "string" ? e["rule"] : "";
      item.evidence["investigate"] = {
        diagnosis: { cause: "", files: file ? [file] : [], lines: [] },
        sonar: rule
          ? { status: "found", issueKey: item.issueKey ?? "", ruleKey: rule, file, message: "", createdDaysAgo: 0 }
          : { status: "none" }
      };
    } else if (e.event === "step.finished" && typeof e.step === "string" && e.skipped == null) {
      if (!item.stepsDone.includes(e.step)) item.stepsDone.push(e.step);
    } else if (e.event === "rejected") {
      const reasons = Array.isArray(e["reasons"]) ? e["reasons"].map(String) : [];
      item.rejections.push({ step: String(e.step ?? ""), reasons, at: e.at });
    } else if (e.event === "pr.opened" || e.event === "item.pr_opened" || e.event === "pr.updated") {
      if (typeof e.url === "string") item.prUrl = e.url;
      if (item.state !== "pr_merged") item.state = "pr_opened";
    } else if (e.event === "court.pr_merged") {
      if (typeof e.url === "string") item.prUrl = e.url;
      item.state = "pr_merged";
    } else if (e.event === "item.left_for_you") {
      item.state = "left_for_you";
    } else if (e.event === "court.left_for_human") {
      item.state = "left_for_human";
    } else if (e.event === "workflow.finished" && typeof e["state"] === "string") {
      if (item.state !== "pr_merged" && item.state !== "left_for_human") item.state = e["state"];
    } else if (e.event === "cost.recorded" && typeof e["usd"] === "number") {
      item.costUsd = Number((item.costUsd + e["usd"]).toFixed(6));
    } else if (e.event === "court.gate_rechecked" && typeof e["status"] === "string") {
      item.evidence["gate_1"] = { qualityGate: { status: e["status"], output: "" } };
    }
  }
  return [...map.values()];
}

export function reconcileItemsWithLog(ledgerItems: readonly ItemRecord[], entries: readonly LogEntry[]): ItemRecord[] {
  if (ledgerItems.length === 0) return itemsFromRunLog(entries);
  const mergedUrls = new Map<string, string | undefined>();
  for (const e of entries) {
    const id = typeof e.id === "string" ? e.id : undefined;
    if (!id) continue;
    if (e.event === "court.pr_merged") {
      mergedUrls.set(id, typeof e.url === "string" ? e.url : undefined);
    } else if (e.event === "court.fix_all") {
      mergedUrls.delete(id);
    }
  }
  return ledgerItems.map((item) => {
    if (!mergedUrls.has(item.id)) return item;
    const url = item.prUrl ?? mergedUrls.get(item.id);
    return { ...item, state: "pr_merged", ...(url ? { prUrl: url } : {}) };
  });
}

const UTC_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

const fmtUtcDayTime = (d: Date) => `${d.getUTCDate()} ${UTC_MONTHS[d.getUTCMonth()]!} ${d.toISOString().slice(11, 16)}`;

export function formatRestartWindow(stoppedAt: string, resumedAt: string): string {
  const startMs = Date.parse(stoppedAt);
  const endMs = Date.parse(resumedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return `${stoppedAt} to ${resumedAt}`;
  const startDate = new Date(startMs);
  const endDate = new Date(endMs);
  if (startDate.toISOString().slice(0, 10) === endDate.toISOString().slice(0, 10)) {
    return `${fmtUtcDayTime(startDate)} to ${endDate.toISOString().slice(11, 16)} UTC`;
  }
  return `${fmtUtcDayTime(startDate)} to ${fmtUtcDayTime(endDate)} UTC`;
}

export function formatShiftWindow(entries: readonly LogEntry[], uptimeMs: number): string {
  const times = entries.map((e) => Date.parse(e.at)).filter((t) => Number.isFinite(t));
  if (times.length === 0) return `uptime ${fmtDuration(uptimeMs)}`;
  const startDate = new Date(Math.min(...times));
  const endDate = new Date(Math.max(...times));
  const startDay = startDate.toISOString().slice(0, 10);
  const endDay = endDate.toISOString().slice(0, 10);
  const startHm = startDate.toISOString().slice(11, 16);
  const endHm = endDate.toISOString().slice(11, 16);
  if (startDay === endDay) return `${startHm}–${endHm} UTC`;
  return `${fmtUtcDayTime(startDate)} – ${fmtUtcDayTime(endDate)} UTC`;
}

const isPrResolved = (state: string) => state === "pr_opened" || state === "pr_merged";

export async function collectReportFacts(
  runsDir: string,
  options: { readonly date?: string; readonly budgetUsd?: number; readonly now?: () => Date } = {}
): Promise<ReportFacts> {
  const now = options.now?.() ?? new Date();
  const date = options.date ?? now.toISOString().slice(0, 10);
  const [ledgerItems, entries, rawCost] = await Promise.all([new Ledger(runsDir).list(), readRunLog(runsDir), summarizeCosts(runsDir)]);
  const items = reconcileItemsWithLog(ledgerItems, entries);
  const cost = rawCost.calls > 0 ? rawCost : summarizeCostsFromLog(entries);

  const firesPutOut: IncidentSummary[] = items
    .filter((i) => i.kind === "incident" && isPrResolved(i.state))
    .map((i) => {
      const notice = sonarNoticeOf(i);
      const prUrl = itemPrUrlOf(i);
      return {
        id: i.id,
        state: i.state,
        what: i.error ? `${i.error.type}: ${i.error.message}${i.error.url ? ` on ${i.error.url}` : ""}` : i.id,
        errorCount: i.count ?? 1,
        ...(notice ? { sonarNotice: notice } : {}),
        proofLine: proofLineOf(i),
        ...(prUrl ? { prUrl } : {})
      };
    });

  const sweepItems = items.filter((i) => i.kind === "sweep");
  const fixedSweeps: SweepSummary[] = sweepItems
    .filter((i) => isPrResolved(i.state))
    .map((i) => {
      const inv = i.evidence["investigate"] as DiagnosisEvidence | undefined;
      const ruleKey = inv?.sonar.status === "found" ? inv.sonar.ruleKey : undefined;
      const prUrl = itemPrUrlOf(i);
      return {
        id: i.id,
        state: i.state,
        ...(i.parentId ? { parentId: i.parentId } : {}),
        file: inv?.diagnosis.files[0] ?? "?",
        ...(ruleKey ? { ruleKey } : {}),
        proofLine: proofLineOf(i),
        ...(prUrl ? { prUrl } : {})
      };
    });

  const notCheckedFixes: NotCheckedItemSummary[] = [];
  const leftForYou: LeftItemSummary[] = [];
  for (const i of items) {
    const prUrl = itemPrUrlOf(i);
    const notChecked = notCheckedReasonsOf(i);
    if (notChecked.length > 0) {
      notCheckedFixes.push({
        id: i.id,
        kind: i.kind,
        state: i.state,
        reasons: notChecked,
        ...(prUrl ? { prUrl } : {})
      });
    }
    if (!isPrResolved(i.state)) {
      const reasons = [...failureReasonsOf(i)];
      for (const r of notChecked) {
        if (!reasons.includes(r)) reasons.push(r);
      }
      leftForYou.push({
        id: i.id,
        kind: i.kind,
        state: i.state,
        reasons,
        ...(prUrl ? { prUrl } : {})
      });
    } else if (notChecked.length > 0) {
      leftForYou.push({
        id: i.id,
        kind: i.kind,
        state: i.state,
        reasons: notChecked,
        ...(prUrl ? { prUrl } : {})
      });
    }
  }

  const caughtMyself: RejectionSummary[] = items.flatMap((i) =>
    (i.rejections ?? []).map((r) => ({ itemId: i.id, step: r.step, reasons: r.reasons }))
  );

  const restarts = computeRestarts(entries, items);
  const { uptimeMs, activeMs, idleMs, heartbeats } = computeTimes(entries);
  const shiftWindow = formatShiftWindow(entries, uptimeMs);
  const prsToApprove = items
    .map((i) => ({ item: i, url: itemPrUrlOf(i) }))
    .filter((x): x is { item: ItemRecord; url: string } => x.item.state === "pr_opened" && Boolean(x.url))
    .map((x) => ({ id: x.item.id, url: x.url }));

  return {
    date,
    shiftWindow,
    firesPutOut,
    firesPrevented: { found: sweepItems.length, fixed: fixedSweeps },
    notCheckedFixes,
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

  const unresolvedLeft = facts.leftForYou.filter((item) => !isPrResolved(item.state));
  const wrongCount = facts.notCheckedFixes.length + facts.caughtMyself.length + unresolvedLeft.length + facts.restarts.length;
  lines.push("", `## ⚠️ What went wrong (${wrongCount})`);
  if (wrongCount === 0) {
    lines.push("- Nothing went wrong.");
  } else {
    for (const item of facts.notCheckedFixes) {
      const plainReasons = item.reasons.map(plainNotCheckedReason);
      lines.push(`- **${item.id}** (not_checked${item.prUrl ? `, ${item.prUrl}` : ""}): ${plainReasons.join("; ")}`);
    }
    for (const r of facts.caughtMyself) {
      lines.push(`- **${r.itemId}** (rejected at ${r.step}): ${r.reasons.join("; ")}`);
    }
    for (const item of unresolvedLeft) {
      const notCheckedSet = new Set(facts.notCheckedFixes.find((n) => n.id === item.id)?.reasons ?? []);
      const humanReasons = item.reasons.filter((reason) => !notCheckedSet.has(reason));
      const summaryReasons = humanReasons.length > 0 ? humanReasons : item.reasons;
      lines.push(`- **${item.id}** (left for you, ${item.state}${item.prUrl ? `, ${item.prUrl}` : ""}): ${summaryReasons.join("; ")}`);
    }
    for (const r of facts.restarts) {
      const when = formatRestartWindow(r.stoppedAt, r.resumedAt);
      const progress = r.resumedItems.length === 0 ? "nothing was in progress" : `${r.resumedItems.length} resumed`;
      lines.push(`- Restart (${when}): ${progress} (pid ${r.stoppedPid} → ${r.resumedPid})`);
    }
  }

  lines.push("", `## 🔥 Fires put out (${facts.firesPutOut.length})`);
  if (facts.firesPutOut.length === 0) {
    lines.push("- None.");
  } else {
    for (const f of facts.firesPutOut) {
      lines.push(`- **${f.id}**: ${f.what} (${f.errorCount} error(s))`);
      if (f.sonarNotice) lines.push(`  - ${f.sonarNotice}`);
      lines.push(`  - Proof: ${f.proofLine}`);
      if (f.prUrl) lines.push(`  - PR: ${f.prUrl}${f.state === "pr_merged" ? " (pr_merged)" : ""}`);
    }
  }

  lines.push("", `## 🛡️ Fires prevented (${facts.firesPrevented.fixed.length} of ${facts.firesPrevented.found} found)`);
  if (facts.firesPrevented.fixed.length === 0) {
    lines.push(facts.firesPrevented.found === 0 ? "- None." : `- 0 fixed out of ${facts.firesPrevented.found} sibling issue(s) queued.`);
  } else {
    for (const s of facts.firesPrevented.fixed) {
      lines.push(`- **${s.id}** (${s.file}${s.ruleKey ? `, ${s.ruleKey}` : ""})`);
      lines.push(`  - Proof: ${s.proofLine}`);
      if (s.prUrl) lines.push(`  - PR: ${s.prUrl}${s.state === "pr_merged" ? " (pr_merged)" : ""}`);
    }
  }

  lines.push("", `## 🙋 Left for you (${facts.leftForYou.length})`);
  if (facts.leftForYou.length === 0) {
    lines.push("- None.");
  } else {
    for (const item of facts.leftForYou) {
      lines.push(`- **${item.id}** (${item.kind}, ${item.state}${item.prUrl ? `, ${item.prUrl}` : ""}): ${item.reasons.join("; ")}`);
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
      lines.push(`- Stopped pid ${r.stoppedPid} at ${r.stoppedAt}, resumed pid ${r.resumedPid} at ${r.resumedAt} (${r.resumedItems.length} resumed, ${r.notRepeated.length} not repeated)`);
      if (r.notRepeated.length > 0) {
        lines.push(`  <details><summary>Not repeated (${r.notRepeated.length} step(s))</summary>`);
        lines.push("");
        for (const step of r.notRepeated) lines.push(`  - ${step}`);
        lines.push("");
        lines.push("  </details>");
      }
    }
  }

  lines.push("", "## 💸 Cost and idle time");
  lines.push(`- Shift window: ${facts.shiftWindow}`);
  const reviewerCost =
    facts.cost.byWho.reviewer > 0 || facts.cost.entries.some((e) => e.who === "reviewer")
      ? `, reviewer $${facts.cost.byWho.reviewer.toFixed(4)}`
      : "";
  lines.push(`- Total spend: $${facts.cost.totalUsd.toFixed(4)} / $${facts.budgetUsd.toFixed(2)} budget (${facts.cost.calls} model call(s): investigator $${facts.cost.byWho.investigator.toFixed(4)}, fixer $${facts.cost.byWho.fixer.toFixed(4)}${reviewerCost}, reporter $${facts.cost.byWho.reporter.toFixed(4)})`);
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
