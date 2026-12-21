/**
 * Safe localhost-only courtroom action handlers:
 * - POST /api/court/fix-all
 * - POST /api/court/approve-verified
 * - POST /api/court/leave
 * - POST /api/court/order
 */
import { appendFile, mkdir } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { Ledger, RunLog, type ItemRecord } from "../ledger/ledger.ts";
import { resolveRootDir, resolveWithin } from "../safety/paths.ts";
import { scrub } from "../safety/scrub.ts";
import type { GitHubClient } from "../tools/github.ts";
import type { SonarClient } from "../tools/sonar.ts";
import { qualityGateCheck, type CheckResult, type GateOptions } from "../verify/verifier.ts";
import type { DiagnosisEvidence } from "../workflow/item.ts";

export interface CourtActionDeps {
  readonly runsDir: string;
  readonly enqueue?: (id: string) => void;
  readonly github?: Pick<GitHubClient, "mergePullRequest">;
  readonly sonar?: SonarClient;
  readonly gate?: Partial<GateOptions>;
  readonly log?: RunLog;
  readonly now?: () => Date;
}

export interface ActionResponse {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const ATTEMPT_KEYS = new Set(["fix_1", "verify_1", "pr_1", "gate_1", "fix_2", "verify_2", "pr_2", "gate_2", "conclude"]);
const FIXABLE_STATES = new Set(["open", "left_for_you", "failed"]);
const DEFERRABLE_STATES = new Set(["waiting", "open", "checking_gate", "left_for_you", "failed"]);

function hostWithoutPort(rawHost: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const close = trimmed.indexOf("]");
    return close === -1 ? trimmed : trimmed.slice(0, close + 1);
  }
  const colon = trimmed.indexOf(":");
  return colon === -1 ? trimmed : trimmed.slice(0, colon);
}

function originHostname(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/** Returns true for IPv6 loopback (::1) or IPv4 127.0.0.0/8 (with optional ::ffff: prefix). */
export function isLoopbackAddress(addr: string): boolean {
  const normalized = addr.trim().toLowerCase();
  if (normalized === "::1") return true;
  const ipv4 = normalized.startsWith("::ffff:") ? normalized.slice("::ffff:".length) : normalized;
  const parts = ipv4.split(".");
  if (parts.length !== 4) return false;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return false;
    const n = Number(part);
    if (n < 0 || n > 255) return false;
    octets.push(n);
  }
  return octets[0] === 127;
}

/** Rejects non-loopback sockets, non-localhost Host headers, and cross-site Origin/Referer headers. */
export function isLocalhostRequest(req: IncomingMessage): boolean {
  const remote = req.socket?.remoteAddress;
  if (remote && !isLoopbackAddress(remote)) {
    return false;
  }
  const hostHeader = req.headers.host;
  if (hostHeader && !LOOPBACK_HOSTS.has(hostWithoutPort(hostHeader))) {
    return false;
  }
  const originHeader = req.headers.origin;
  if (originHeader && originHeader !== "null") {
    const host = originHostname(originHeader);
    if (!host || !LOOPBACK_HOSTS.has(host)) return false;
  }
  const refererHeader = req.headers.referer;
  if (refererHeader) {
    const host = originHostname(refererHeader);
    if (!host || !LOOPBACK_HOSTS.has(host)) return false;
  }
  return true;
}

function attemptFor(item: ItemRecord): number {
  const fix2 = item.evidence["fix_2"] as { skipped?: string } | undefined;
  return fix2 && fix2.skipped === undefined ? 2 : 1;
}

function prInfoOf(item: ItemRecord): { number?: number; url?: string } {
  const n = attemptFor(item);
  const pr = (item.evidence[`pr_${n}`] ?? item.evidence["pr_1"]) as { number?: number; url?: string; skipped?: string } | undefined;
  const url = item.prUrl ?? (pr?.skipped === undefined ? pr?.url : undefined);
  let number = pr?.skipped === undefined ? pr?.number : undefined;
  if (number === undefined && url) {
    const match = /\/pull\/(\d+)(?:[/?#]|$)/.exec(url);
    if (match) number = Number(match[1]);
  }
  return { ...(number !== undefined ? { number } : {}), ...(url ? { url } : {}) };
}

function gateCheckOf(item: ItemRecord): CheckResult | undefined {
  const n = attemptFor(item);
  const gate = item.evidence[`gate_${n}`] as { qualityGate?: CheckResult; skipped?: string } | undefined;
  if (!gate || gate.skipped !== undefined) return undefined;
  return gate.qualityGate;
}

function resetAttemptEvidence(item: ItemRecord): { stepsDone: string[]; evidence: Record<string, unknown> } {
  const keepInvestigate = item.stepsDone.includes("investigate") && item.evidence["investigate_error"] === undefined;
  const stepsDone = item.stepsDone.filter((s) => (s === "investigate" ? keepInvestigate : !ATTEMPT_KEYS.has(s)));
  const evidence: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item.evidence)) {
    const isAttemptKey = ATTEMPT_KEYS.has(k);
    const isAttemptErr = k.endsWith("_error") && (ATTEMPT_KEYS.has(k.slice(0, -6)) || !keepInvestigate);
    if (!isAttemptKey && !isAttemptErr) evidence[k] = v;
  }
  return { stepsDone, evidence };
}

function runLogFor(deps: CourtActionDeps): RunLog {
  return deps.log ?? new RunLog(deps.runsDir, deps.now);
}

export async function handleFixAll(deps: CourtActionDeps): Promise<ActionResponse> {
  const ledger = new Ledger(deps.runsDir, deps.now);
  const items = await ledger.list();
  const eligible = items.filter((i) => FIXABLE_STATES.has(i.state));

  if (!deps.enqueue) {
    return {
      status: 503,
      body: {
        ok: false,
        error: "No active runner is attached to this server; start Sedena with `sedena start` to re-run fixes live.",
        eligible: eligible.map((i) => i.id),
        queued: []
      }
    };
  }

  if (eligible.length === 0) {
    return { status: 200, body: { ok: true, queued: [], message: "No open, left_for_you, or failed items to re-enqueue." } };
  }

  const log = runLogFor(deps);
  const queued: string[] = [];
  for (const item of eligible) {
    const prev = item.state;
    if (prev !== "open") {
      const reset = resetAttemptEvidence(item);
      await ledger.update(item.id, () => ({ state: "open", stepsDone: reset.stepsDone, evidence: reset.evidence }));
    }
    deps.enqueue(item.id);
    await log.append({ event: "court.fix_all", id: item.id, previousState: prev });
    queued.push(item.id);
  }

  return { status: 200, body: { ok: true, queued, message: `Queued ${queued.length} item(s) for another attempt.` } };
}

async function recheckGates(deps: CourtActionDeps, ledger: Ledger, items: readonly ItemRecord[], itemIds?: readonly string[]): Promise<ActionResponse> {
  if (!deps.sonar) {
    return {
      status: 503,
      body: { ok: false, error: "SonarQube client is not configured on this server; cannot re-check quality gates live." }
    };
  }
  const filter = itemIds && itemIds.length > 0 ? new Set(itemIds) : undefined;
  const candidates = items.filter((item) => {
    if (filter && !filter.has(item.id)) return false;
    if (item.state === "pr_merged" || item.state === "left_for_human" || item.state === "left_for_you" || item.state === "failed") return false;
    const pr = prInfoOf(item);
    const gate = gateCheckOf(item);
    return pr.number !== undefined && (item.state === "checking_gate" || gate?.status !== "passed");
  });

  const log = runLogFor(deps);
  const gateOpts: Partial<GateOptions> = deps.gate ?? { timeoutMs: 12_000, intervalMs: 2_000 };
  const results: Array<{ id: string; status: string; output: string }> = [];

  for (const item of candidates) {
    const n = attemptFor(item);
    const pr = prInfoOf(item);
    const fix = item.evidence[`fix_${n}`] as { commit?: string } | undefined;
    if (!pr.number || !fix?.commit) {
      results.push({ id: item.id, status: "not_checked", output: "missing PR number or fix commit in ledger" });
      continue;
    }
    const sonarEv = (item.evidence["investigate"] as DiagnosisEvidence | undefined)?.sonar;
    const issue = sonarEv?.status === "found" ? { key: sonarEv.issueKey, rule: sonarEv.ruleKey, file: sonarEv.file } : undefined;
    const check = await qualityGateCheck(deps.sonar, { pullRequest: pr.number, commit: fix.commit, ...(issue ? { issue } : {}) }, gateOpts);
    await ledger.update(item.id, (cur) => ({
      ...(check.status === "passed" && cur.state === "checking_gate" ? { state: "pr_opened", ...(pr.url && !cur.prUrl ? { prUrl: pr.url } : {}) } : {}),
      stepsDone: cur.stepsDone.includes(`gate_${n}`) ? cur.stepsDone : [...cur.stepsDone, `gate_${n}`],
      evidence: {
        ...cur.evidence,
        [`gate_${n}`]: { attempt: n, qualityGate: check, reasons: check.status === "failed" ? [`check 4 failed: ${check.output}`] : [] }
      }
    }));
    await log.append({ event: "court.gate_rechecked", id: item.id, prNumber: pr.number, status: check.status });
    results.push({ id: item.id, status: check.status, output: check.output });
  }

  return {
    status: 200,
    body: {
      ok: true,
      rechecked: results,
      message: results.length === 0 ? "No checking_gate or not_checked PRs to re-check." : `Re-checked ${results.length} PR gate(s).`
    }
  };
}

export async function handleApproveVerified(
  deps: CourtActionDeps,
  payload: { readonly recheckGate?: boolean; readonly itemIds?: readonly string[] } = {}
): Promise<ActionResponse> {
  const ledger = new Ledger(deps.runsDir, deps.now);
  const items = await ledger.list();
  if (payload.recheckGate) return recheckGates(deps, ledger, items, payload.itemIds);

  if (!deps.github) {
    return {
      status: 503,
      body: { ok: false, error: "GitHub client is not configured on this server; cannot merge pull requests live." }
    };
  }

  const filter = payload.itemIds && payload.itemIds.length > 0 ? new Set(payload.itemIds) : undefined;
  const candidates = items.filter((item) => {
    if (filter && !filter.has(item.id)) return false;
    if (item.state === "pr_merged" || item.state === "left_for_human") return false;
    const pr = prInfoOf(item);
    return pr.number !== undefined || item.state === "pr_opened" || item.state === "checking_gate";
  });

  if (candidates.length === 0) {
    return { status: 200, body: { ok: true, merged: [], refused: [], message: "No open pull requests found to merge." } };
  }

  const log = runLogFor(deps);
  const at = (deps.now?.() ?? new Date()).toISOString();
  const merged: Array<{ id: string; prNumber: number; url?: string }> = [];
  const refused: Array<{ id: string; prNumber?: number; reason: string }> = [];

  for (const item of candidates) {
    const pr = prInfoOf(item);
    const gate = gateCheckOf(item);
    const gateStatus = gate?.status ?? "not_checked";
    if (item.state === "left_for_you" || item.state === "failed") {
      refused.push({ id: item.id, ...(pr.number !== undefined ? { prNumber: pr.number } : {}), reason: `item is in state '${item.state}'` });
      continue;
    }
    if (pr.number === undefined) {
      refused.push({ id: item.id, reason: "no pull request number recorded" });
      continue;
    }
    if (gateStatus !== "passed") {
      refused.push({
        id: item.id,
        prNumber: pr.number,
        reason: `Check 4 SonarQube quality gate is '${gateStatus}' (must be 'passed')`
      });
      continue;
    }
    if (item.state !== "pr_opened") {
      refused.push({ id: item.id, prNumber: pr.number, reason: `item state is '${item.state}' (must be 'pr_opened')` });
      continue;
    }

    const res = await deps.github.mergePullRequest(pr.number);
    await ledger.update(item.id, (cur) => ({
      state: "pr_merged",
      evidence: { ...cur.evidence, merged: { at, prNumber: pr.number, ...(res.sha ? { sha: res.sha } : {}), message: res.message } }
    }));
    await log.append({ event: "court.pr_merged", id: item.id, prNumber: pr.number, ...(pr.url ? { url: pr.url } : {}) });
    merged.push({ id: item.id, prNumber: pr.number, ...(pr.url ? { url: pr.url } : {}) });
  }

  if (merged.length === 0 && refused.length > 0) {
    return {
      status: 409,
      body: {
        ok: false,
        error: `Merge refused: ${refused.map((r) => `${r.id}: ${r.reason}`).join("; ")}`,
        merged,
        refused
      }
    };
  }

  const msg =
    refused.length > 0
      ? `Merged ${merged.length} verified PR(s); refused ${refused.length} unverified PR(s).`
      : `Merged ${merged.length} verified PR(s).`;
  return { status: 200, body: { ok: true, merged, refused, message: msg } };
}

export async function handleLeaveWaiting(deps: CourtActionDeps, payload: { readonly itemIds?: readonly string[] } = {}): Promise<ActionResponse> {
  const ledger = new Ledger(deps.runsDir, deps.now);
  const items = await ledger.list();
  const filter = payload.itemIds && payload.itemIds.length > 0 ? new Set(payload.itemIds) : undefined;
  const targets = items.filter((item) => {
    if (filter && !filter.has(item.id)) return false;
    return DEFERRABLE_STATES.has(item.state);
  });

  if (targets.length === 0) {
    return { status: 200, body: { ok: true, deferred: [], message: "No waiting or pending items to defer." } };
  }

  const log = runLogFor(deps);
  const at = (deps.now?.() ?? new Date()).toISOString();
  const deferred: string[] = [];

  for (const item of targets) {
    const previousState = item.state;
    await ledger.update(item.id, (cur) => ({
      state: "left_for_human",
      evidence: { ...cur.evidence, deferred: { at, previousState, reason: "marked left_for_human from courtroom" } }
    }));
    await log.append({ event: "court.left_for_human", id: item.id, previousState });
    deferred.push(item.id);
  }

  return { status: 200, body: { ok: true, deferred, message: `Marked ${deferred.length} item(s) left_for_human (PRs and branches kept intact).` } };
}

export async function handleCustomOrder(deps: CourtActionDeps, payload: { readonly order?: unknown } = {}): Promise<ActionResponse> {
  if (typeof payload.order !== "string" || payload.order.trim().length === 0) {
    return { status: 400, body: { ok: false, error: "order must be a non-empty string" } };
  }
  const clean = scrub(payload.order.trim()).slice(0, 1000);
  const at = (deps.now?.() ?? new Date()).toISOString();
  const runnerActive = Boolean(deps.enqueue);
  const record = { at, order: clean, runnerActive };

  const safeRunsDir = resolveRootDir(deps.runsDir);
  await mkdir(safeRunsDir, { recursive: true });
  await appendFile(resolveWithin(safeRunsDir, "court-orders.jsonl"), `${JSON.stringify(record)}\n`);
  await runLogFor(deps).append({ event: "court.order", order: clean, runnerActive });

  const message = runnerActive
    ? "Decree saved to runs/court-orders.jsonl and recorded in the run log."
    : "Decree saved to runs/court-orders.jsonl and run log; no active runner is attached to execute live actions.";
  return { status: 200, body: { ok: true, saved: true, runnerActive, order: clean, message } };
}
