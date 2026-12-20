/**
 * Spec 08 · The court: live dashboard (`GET /`, `GET /api/status`) and the Roman edict morning report
 * (`GET /report`, `GET /court.css`), reading solely from existing ledger, run-log, cost, and report files.
 */
import { readdir, readFile } from "node:fs/promises";
import { Ledger, type ItemRecord } from "../ledger/ledger.ts";
import { readRunLog } from "../resume/analyze.ts";
import { scrub } from "../safety/scrub.ts";
import type { CheckResult, LocalChecks } from "../verify/verifier.ts";
import type { DiagnosisEvidence } from "../workflow/item.ts";
import { collectReportFacts, reportFileFor, type ReportFacts } from "./reporter.ts";
import { localDateString } from "./scheduler.ts";

export type DisplayCheckStatus = "passed" | "failed" | "not checked";

export interface CourtStage {
  readonly name: "investigate" | "fix" | "verify" | "pr" | "gate";
  readonly status: "done" | "active" | "failed" | "pending" | "skipped";
}

export interface CourtItem {
  readonly id: string;
  readonly kind: ItemRecord["kind"];
  readonly state: string;
  readonly parentId?: string;
  readonly issueKey?: string;
  readonly count: number;
  readonly summary: string;
  readonly currentStep: string;
  readonly steps: readonly CourtStage[];
  readonly checks: {
    readonly failsOnBase: DisplayCheckStatus;
    readonly passesOnFix: DisplayCheckStatus;
    readonly fullSuite: DisplayCheckStatus;
    readonly qualityGate: DisplayCheckStatus;
    readonly anticheat: string;
  };
  readonly rejections: readonly { readonly step: string; readonly reasons: readonly string[] }[];
  readonly prUrl?: string;
  readonly costUsd: number;
  readonly updatedAt: string;
}

export interface CourtStatus {
  readonly uptimeMs: number;
  readonly activeMs: number;
  readonly idleMs: number;
  readonly heartbeats: number;
  readonly lastHeartbeat: string | null;
  readonly budgetUsd: number;
  readonly cost: ReportFacts["cost"];
  readonly restarts: ReportFacts["restarts"];
  readonly items: readonly CourtItem[];
  readonly sweepQueue: readonly {
    readonly id: string;
    readonly parentId?: string;
    readonly issueKey?: string;
    readonly state: string;
    readonly file: string;
    readonly ruleKey?: string;
    readonly prUrl?: string;
  }[];
}

export const COURT_CSS = `/* Sedena court stylesheet (tokens from web/src/styles/global.css) */
:root {
  color-scheme: dark;
  --bg: rgb(18, 19, 22);
  --dark: rgb(228, 228, 228);
  --accent: rgb(163, 164, 168);
  --border: rgb(64, 67, 74);
  --dark-60: rgba(0, 0, 0, 0.6);
  --dark-4: rgba(228, 228, 228, 0.05);
  --surface-inverse: rgb(25, 26, 30);
  --on-inverse: rgb(224, 224, 224);
  --parchment: #f4ecd8;
  --parchment-ink: #1e1b16;
  --parchment-muted: #5a5143;
  --parchment-border: #cbbca0;
  --seal: #8b1e1e;
  --seal-edge: #5f1111;
  --ok: #5ec47f;
  --bad: #e36d6d;
  --font-serif: "Times New Roman", Times, serif;
  --font-sans: "Geist Sans", ui-sans-serif, system-ui, sans-serif;
  --font-mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
}
* { box-sizing: border-box; margin: 0; }
body {
  min-height: 100vh;
  background: var(--bg);
  color: var(--dark);
  font-family: var(--font-sans);
  line-height: 1.5;
  padding: 28px 24px 64px;
}
a { color: inherit; }
.wrap { max-width: 1120px; margin: 0 auto; }
.topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 24px;
  flex-wrap: wrap;
}
.brand { font-family: var(--font-mono); font-size: 13px; letter-spacing: 0.14em; text-transform: uppercase; }
.nav { display: flex; gap: 12px; font-family: var(--font-mono); font-size: 12px; }
.nav a {
  text-decoration: none;
  padding: 6px 12px;
  border: 1px solid var(--border);
  color: var(--accent);
}
.nav a.active, .nav a:hover { color: var(--dark); border-color: var(--dark); }
.metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border: 1px solid var(--border);
  margin-bottom: 24px;
}
.metric { padding: 16px; border-right: 1px solid var(--border); background: var(--dark-4); }
.metric:last-child { border-right: 0; }
.label { font-family: var(--font-mono); font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--accent); }
.value { font-size: 22px; font-weight: 600; margin-top: 6px; font-family: var(--font-mono); }
.sub { font-size: 12px; color: var(--accent); margin-top: 4px; font-family: var(--font-mono); }
.section { border: 1px solid var(--border); margin-bottom: 24px; }
.section-head {
  display: flex; justify-content: space-between; align-items: center;
  padding: 12px 16px; border-bottom: 1px solid var(--border); background: var(--dark-4);
  font-family: var(--font-mono); font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em;
}
.list { display: flex; flex-direction: column; }
.row { padding: 14px 16px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; }
.row:last-child { border-bottom: 0; }
.row-top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.mono { font-family: var(--font-mono); font-size: 12px; }
.pill { font-family: var(--font-mono); font-size: 11px; padding: 2px 8px; border: 1px solid var(--border); text-transform: uppercase; }
.pill-passed, .pill-done { color: var(--ok); border-color: var(--ok); }
.pill-failed { color: var(--bad); border-color: var(--bad); }
.pill-active { color: #e8c468; border-color: #e8c468; }
.stages, .checks { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.empty { padding: 18px 16px; color: var(--accent); font-family: var(--font-mono); font-size: 12px; }
@media (max-width: 809px) {
  .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .metric:nth-child(2) { border-right: 0; }
  .metric:nth-child(-n+2) { border-bottom: 1px solid var(--border); }
}

/* Roman edict scroll (/report) */
.court-stage { display: flex; flex-direction: column; align-items: center; padding: 24px 0 40px; }
.sealed-scroll {
  width: min(720px, 100%);
  background: var(--parchment);
  color: var(--parchment-ink);
  border: 1px solid var(--parchment-border);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
  padding: 40px 32px;
  text-align: center;
  position: relative;
}
.sealed-scroll[hidden] { display: none; }
.seal-btn {
  appearance: none;
  border: 0;
  background: transparent;
  cursor: pointer;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  color: var(--parchment-ink);
}
.wax-seal {
  width: 88px; height: 88px; border-radius: 50%;
  background: radial-gradient(circle at 35% 30%, #b32b2b, var(--seal) 62%, var(--seal-edge));
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35), inset 0 2px 6px rgba(255, 255, 255, 0.25);
  display: grid; place-items: center;
  color: #f6e4c4;
  transition: transform 0.35s var(--ease-out), opacity 0.35s var(--ease-out);
}
.seal-btn:hover .wax-seal { transform: scale(1.05); }
.sealed-scroll.is-breaking .wax-seal { transform: scale(1.22) rotate(12deg); opacity: 0; }
.seal-caption { font-family: var(--font-serif); font-size: 20px; letter-spacing: 0.02em; }
.cta {
  display: inline-block;
  padding: 8px 18px;
  background: var(--seal);
  color: #f9f2e4;
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  border: 1px solid var(--seal-edge);
  cursor: pointer;
}
.edict {
  width: min(760px, 100%);
  background: var(--parchment);
  color: var(--parchment-ink);
  border: 1px solid var(--parchment-border);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
  padding: 40px 44px;
  font-family: var(--font-serif);
  transform-origin: top center;
  overflow: hidden;
}
.edict[hidden] { display: none; }
.edict.is-unrolling { animation: unroll 1.5s var(--ease-out) both; }
@keyframes unroll {
  from { max-height: 96px; opacity: 0.35; transform: scaleY(0.18); }
  to { max-height: 4000px; opacity: 1; transform: scaleY(1); }
}
@media (prefers-reduced-motion: reduce) {
  .wax-seal { transition: none; }
  .edict.is-unrolling { animation: none; }
}
.edict-controls { display: flex; gap: 10px; flex-wrap: wrap; justify-content: flex-end; margin-bottom: 18px; }
.edict-btn {
  padding: 7px 14px;
  border: 1px solid var(--parchment-border);
  background: #ebe0c4;
  color: var(--parchment-ink);
  font-family: var(--font-mono);
  font-size: 12px;
  cursor: pointer;
}
.edict-btn:hover { border-color: var(--parchment-ink); }
.edict h1 { font-size: 26px; letter-spacing: 0.08em; text-transform: uppercase; border-bottom: 2px solid var(--parchment-border); padding-bottom: 10px; }
.edict-greet { font-style: italic; font-size: 18px; margin: 14px 0 22px; color: var(--parchment-muted); }
.edict h2 { font-size: 18px; margin: 22px 0 8px; border-bottom: 1px solid var(--parchment-border); padding-bottom: 4px; }
.edict ul { padding-left: 20px; margin: 6px 0; }
.edict li { margin: 6px 0; }
.edict a { color: #6e1a1a; }
.edict-close { margin-top: 28px; padding-top: 16px; border-top: 2px solid var(--parchment-border); font-size: 18px; font-style: italic; }
`;

const esc = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function displayCheck(c?: CheckResult): DisplayCheckStatus {
  if (!c || c.status === "not_checked") return "not checked";
  return c.status;
}

function stagesOf(item: ItemRecord): { currentStep: string; steps: CourtStage[]; attempt: number } {
  const attempt = item.evidence["fix_2"] && (item.evidence["fix_2"] as { skipped?: string }).skipped === undefined ? 2 : 1;
  const order: CourtStage["name"][] = item.kind === "incident" ? ["investigate", "fix", "verify", "pr", "gate"] : ["fix", "verify", "pr", "gate"];
  const stepKey = (name: CourtStage["name"]) => (name === "investigate" ? "investigate" : `${name}_${attempt}`);
  const activeMap: Record<string, CourtStage["name"]> = {
    investigating: "investigate",
    fixing: "fix",
    verifying: "verify",
    opening_pr: "pr",
    checking_gate: "gate"
  };

  const steps: CourtStage[] = order.map((name) => {
    const key = stepKey(name);
    const ev = item.evidence[key] as { skipped?: string } | undefined;
    if (item.evidence[`${key}_error`] !== undefined) return { name, status: "failed" };
    if (item.stepsDone.includes(key)) return { name, status: ev?.skipped ? "skipped" : "done" };
    if (activeMap[item.state] === name) return { name, status: "active" };
    return { name, status: "pending" };
  });

  const active = steps.find((s) => s.status === "active" || s.status === "failed");
  const currentStep = active ? active.name : item.state === "pr_opened" || item.state === "left_for_you" ? item.state : item.state;
  return { currentStep, steps, attempt };
}

export async function collectCourtStatus(runsDir: string, budgetUsd = 3): Promise<CourtStatus> {
  const [facts, items, entries] = await Promise.all([collectReportFacts(runsDir, { budgetUsd }), new Ledger(runsDir).list(), readRunLog(runsDir)]);
  const lastHeartbeat = [...entries].reverse().find((e) => e.event === "heartbeat")?.at ?? null;

  const mapped: CourtItem[] = items.map((item) => {
    const { currentStep, steps, attempt } = stagesOf(item);
    const ver = item.evidence[`verify_${attempt}`] as LocalChecks | undefined;
    const gate = item.evidence[`gate_${attempt}`] as { qualityGate?: CheckResult; skipped?: string } | undefined;
    const inv = item.evidence["investigate"] as DiagnosisEvidence | undefined;
    const summary = item.error
      ? `${item.error.type}: ${item.error.message}${item.error.url ? ` on ${item.error.url}` : ""}`
      : inv?.diagnosis.cause ?? item.id;
    return {
      id: item.id,
      kind: item.kind,
      state: item.state,
      ...(item.parentId ? { parentId: item.parentId } : {}),
      ...(item.issueKey ? { issueKey: item.issueKey } : {}),
      count: item.count ?? 1,
      summary: scrub(summary),
      currentStep,
      steps,
      checks: {
        failsOnBase: displayCheck(ver?.failsOnBase),
        passesOnFix: displayCheck(ver?.passesOnFix),
        fullSuite: displayCheck(ver?.fullSuite),
        qualityGate: displayCheck(gate?.skipped ? undefined : gate?.qualityGate),
        anticheat: ver ? (ver.anticheat.length === 0 ? "clean" : ver.anticheat.map((h) => h.rule).join(", ")) : "not checked"
      },
      rejections: (item.rejections ?? []).map((r) => ({ step: r.step, reasons: r.reasons })),
      ...(item.prUrl ? { prUrl: item.prUrl } : {}),
      costUsd: item.costUsd ?? 0,
      updatedAt: item.updatedAt
    };
  });

  const sweepQueue = items
    .filter((i) => i.kind === "sweep")
    .map((i) => {
      const inv = i.evidence["investigate"] as DiagnosisEvidence | undefined;
      const ruleKey = inv?.sonar.status === "found" ? inv.sonar.ruleKey : undefined;
      return {
        id: i.id,
        ...(i.parentId ? { parentId: i.parentId } : {}),
        ...(i.issueKey ? { issueKey: i.issueKey } : {}),
        state: i.state,
        file: inv?.diagnosis.files[0] ?? "?",
        ...(ruleKey ? { ruleKey } : {}),
        ...(i.prUrl ? { prUrl: i.prUrl } : {})
      };
    });

  return {
    uptimeMs: facts.uptimeMs,
    activeMs: facts.activeMs,
    idleMs: facts.idleMs,
    heartbeats: facts.heartbeats,
    lastHeartbeat,
    budgetUsd: facts.budgetUsd,
    cost: facts.cost,
    restarts: facts.restarts,
    items: mapped,
    sweepQueue
  };
}

export async function resolveReportDate(runsDir: string, requestedDate?: string): Promise<string> {
  if (requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) return requestedDate;
  let names: string[];
  try {
    names = await readdir(runsDir);
  } catch {
    return localDateString(new Date());
  }
  const reportDates = names
    .map((n) => /^report-(\d{4}-\d{2}-\d{2})\.md$/.exec(n)?.[1])
    .filter((d): d is string => Boolean(d))
    .sort();
  if (reportDates.length > 0) return reportDates.at(-1)!;
  const logDates = names
    .map((n) => /^night-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(n)?.[1])
    .filter((d): d is string => Boolean(d))
    .sort();
  return logDates.at(-1) ?? localDateString(new Date());
}

async function readExistingLead(runsDir: string, date: string): Promise<string | undefined> {
  let raw: string;
  try {
    raw = await readFile(reportFileFor(runsDir, date), "utf8");
  } catch {
    return undefined;
  }
  const marker = "\n## ";
  const firstNl = raw.indexOf("\n");
  const sec = raw.indexOf(marker);
  if (firstNl === -1 || sec === -1 || sec <= firstNl) return undefined;
  const lead = raw.slice(firstNl + 1, sec).trim();
  return lead || undefined;
}

const fmtDuration = (ms: number) => {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
};

export function renderDashboardHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sedena · The Court</title>
  <link rel="stylesheet" href="/court.css" />
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">Sedena · Night Watch Court</div>
      <nav class="nav">
        <a href="/" class="active">Live Court</a>
        <a href="/report">Acta Diurna</a>
      </nav>
    </header>

    <section class="metrics" aria-label="Night shift summary">
      <div class="metric">
        <div class="label">Uptime</div>
        <div class="value" id="m-uptime">—</div>
        <div class="sub" id="m-times">active — · idle —</div>
      </div>
      <div class="metric">
        <div class="label">Last Heartbeat</div>
        <div class="value" id="m-beats">0</div>
        <div class="sub" id="m-last-beat">none yet</div>
      </div>
      <div class="metric">
        <div class="label">Spend vs Budget</div>
        <div class="value" id="m-spend">$0.0000</div>
        <div class="sub" id="m-budget">of $3.00 budget</div>
      </div>
      <div class="metric">
        <div class="label">Restarts</div>
        <div class="value" id="m-restarts">0</div>
        <div class="sub" id="m-sweep-count">0 sweep item(s)</div>
      </div>
    </section>

    <section class="section">
      <div class="section-head"><span>Incidents &amp; Items</span><span id="refresh-note">refreshing every 5s</span></div>
      <div class="list" id="items-list"><div class="empty">Loading ledger…</div></div>
    </section>

    <section class="section">
      <div class="section-head"><span>Sweep Queue</span><span id="sweep-badge">0</span></div>
      <div class="list" id="sweep-list"><div class="empty">No sibling issues queued yet.</div></div>
    </section>

    <section class="section">
      <div class="section-head"><span>Restarts</span><span id="restarts-badge">0</span></div>
      <div class="list" id="restarts-list"><div class="empty">Single uninterrupted run.</div></div>
    </section>
  </div>

  <script>
    const el = (tag, cls, text) => {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const fmt = (ms) => {
      const s = Math.round((ms || 0) / 1000);
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      return h > 0 ? h + "h " + m + "m" : m > 0 ? m + "m " + (s % 60) + "s" : s + "s";
    };
    const pillClass = (status) => {
      if (status === "passed" || status === "done") return "pill pill-passed";
      if (status === "failed") return "pill pill-failed";
      if (status === "active") return "pill pill-active";
      return "pill";
    };

    function render(data) {
      document.getElementById("m-uptime").textContent = fmt(data.uptimeMs);
      document.getElementById("m-times").textContent = "active " + fmt(data.activeMs) + " · idle " + fmt(data.idleMs);
      document.getElementById("m-beats").textContent = String(data.heartbeats) + " beat(s)";
      document.getElementById("m-last-beat").textContent = data.lastHeartbeat || "none yet";
      document.getElementById("m-spend").textContent = "$" + Number(data.cost.totalUsd || 0).toFixed(4);
      document.getElementById("m-budget").textContent = "of $" + Number(data.budgetUsd || 3).toFixed(2) + " (" + (data.cost.calls || 0) + " call(s))";
      document.getElementById("m-restarts").textContent = String((data.restarts || []).length);
      document.getElementById("m-sweep-count").textContent = String((data.sweepQueue || []).length) + " sweep item(s)";

      const itemsList = document.getElementById("items-list");
      itemsList.textContent = "";
      if (!data.items || data.items.length === 0) {
        itemsList.appendChild(el("div", "empty", "No incidents recorded yet."));
      } else {
        for (const item of data.items) {
          const row = el("div", "row");
          const top = el("div", "row-top");
          const left = el("div", "mono", item.id + " · " + item.kind + " · x" + item.count + " · $" + Number(item.costUsd || 0).toFixed(4));
          const right = el("div", "stages");
          right.appendChild(el("span", pillClass(item.state === "pr_opened" ? "passed" : item.state === "failed" || item.state === "left_for_you" ? "failed" : "active"), item.state));
          if (item.prUrl) {
            const a = el("a", "pill", "PR");
            a.href = item.prUrl;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            right.appendChild(a);
          }
          top.append(left, right);
          row.appendChild(top);
          row.appendChild(el("div", "", item.summary));

          const stages = el("div", "stages");
          for (const st of item.steps || []) {
            stages.appendChild(el("span", pillClass(st.status), st.name + ": " + st.status));
          }
          row.appendChild(stages);

          const checks = el("div", "checks");
          const c = item.checks || {};
          for (const [label, val] of [["base", c.failsOnBase], ["fix", c.passesOnFix], ["suite", c.fullSuite], ["sonar", c.qualityGate], ["anti-cheat", c.anticheat]]) {
            checks.appendChild(el("span", pillClass(val === "clean" ? "passed" : val), label + ": " + (val || "not checked")));
          }
          row.appendChild(checks);
          itemsList.appendChild(row);
        }
      }

      const sweepList = document.getElementById("sweep-list");
      document.getElementById("sweep-badge").textContent = String((data.sweepQueue || []).length);
      sweepList.textContent = "";
      if (!data.sweepQueue || data.sweepQueue.length === 0) {
        sweepList.appendChild(el("div", "empty", "No sibling issues queued yet."));
      } else {
        for (const s of data.sweepQueue) {
          const row = el("div", "row");
          const top = el("div", "row-top");
          top.appendChild(el("span", "mono", s.id + " (" + s.file + (s.ruleKey ? ", " + s.ruleKey : "") + ")"));
          const right = el("span", "stages");
          right.appendChild(el("span", pillClass(s.state === "pr_opened" ? "passed" : s.state === "failed" || s.state === "left_for_you" ? "failed" : "active"), s.state));
          if (s.prUrl) {
            const a = el("a", "pill", "PR");
            a.href = s.prUrl;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            right.appendChild(a);
          }
          top.appendChild(right);
          row.appendChild(top);
          sweepList.appendChild(row);
        }
      }

      const restartsList = document.getElementById("restarts-list");
      document.getElementById("restarts-badge").textContent = String((data.restarts || []).length);
      restartsList.textContent = "";
      if (!data.restarts || data.restarts.length === 0) {
        restartsList.appendChild(el("div", "empty", "Single uninterrupted run."));
      } else {
        for (const r of data.restarts) {
          const row = el("div", "row");
          row.appendChild(el("div", "mono", "pid " + r.stoppedPid + " stopped at " + r.stoppedAt + " -> pid " + r.resumedPid + " resumed at " + r.resumedAt));
          if (r.notRepeated && r.notRepeated.length > 0) {
            row.appendChild(el("div", "sub", "Not repeated: " + r.notRepeated.join("; ")));
          }
          restartsList.appendChild(row);
        }
      }
    }

    async function refresh() {
      try {
        const res = await fetch("/api/status", { cache: "no-store" });
        if (res.ok) render(await res.json());
      } catch {}
    }
    refresh();
    setInterval(refresh, 5000);
  </script>
</body>
</html>
`;
}

export async function renderEdictHtml(runsDir: string, options: { readonly date?: string; readonly budgetUsd?: number } = {}): Promise<string> {
  const date = await resolveReportDate(runsDir, options.date);
  const [facts, lead] = await Promise.all([
    collectReportFacts(runsDir, { date, budgetUsd: options.budgetUsd ?? 3 }),
    readExistingLead(runsDir, date)
  ]);

  const putOutItems =
    facts.firesPutOut.length === 0
      ? "<li>None.</li>"
      : facts.firesPutOut
          .map((f) => {
            const pr = f.prUrl ? ` · <a href="${esc(f.prUrl)}" target="_blank" rel="noopener noreferrer">${esc(f.prUrl)}</a>` : "";
            const notice = f.sonarNotice ? `<div>${esc(f.sonarNotice)}</div>` : "";
            return `<li><strong>${esc(f.id)}</strong>: ${esc(f.what)} (${f.errorCount} error(s))${notice}<div>Proof: ${esc(f.proofLine)}${pr}</div></li>`;
          })
          .join("");

  const preventedItems =
    facts.firesPrevented.fixed.length === 0
      ? `<li>${facts.firesPrevented.found === 0 ? "None." : `0 fixed out of ${facts.firesPrevented.found} sibling issue(s) queued.`}</li>`
      : facts.firesPrevented.fixed
          .map((s) => {
            const pr = s.prUrl ? ` · <a href="${esc(s.prUrl)}" target="_blank" rel="noopener noreferrer">${esc(s.prUrl)}</a>` : "";
            return `<li><strong>${esc(s.id)}</strong> (${esc(s.file)}${s.ruleKey ? `, ${esc(s.ruleKey)}` : ""})<div>Proof: ${esc(s.proofLine)}${pr}</div></li>`;
          })
          .join("");

  const leftItems =
    facts.leftForYou.length === 0
      ? "<li>None.</li>"
      : facts.leftForYou.map((i) => `<li><strong>${esc(i.id)}</strong> (${esc(i.kind)}, ${esc(i.state)}): ${esc(i.reasons.join("; "))}</li>`).join("");

  const caughtItems =
    facts.caughtMyself.length === 0
      ? "<li>No fixes rejected.</li>"
      : facts.caughtMyself.map((r) => `<li><strong>${esc(r.itemId)}</strong> (${esc(r.step)}): ${esc(r.reasons.join("; "))}</li>`).join("");

  const restartItems =
    facts.restarts.length === 0
      ? "<li>None (single uninterrupted run).</li>"
      : facts.restarts
          .map((r) => {
            const notRep = r.notRepeated.length > 0 ? `<div>Not repeated: ${esc(r.notRepeated.join("; "))}</div>` : "";
            return `<li>Stopped pid ${r.stoppedPid} at ${esc(r.stoppedAt)}, resumed pid ${r.resumedPid} at ${esc(r.resumedAt)} (resumed: ${esc(r.resumedItems.join(", ") || "none")})${notRep}</li>`;
          })
          .join("");

  const prLinks =
    facts.needsYou.prsToApprove.length === 0
      ? "<li>No pull requests waiting for approval.</li>"
      : facts.needsYou.prsToApprove
          .map((p) => `<li><strong>${esc(p.id)}</strong>: <a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.url)}</a></li>`)
          .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ACTA DIURNA · ${esc(facts.date)}</title>
  <link rel="stylesheet" href="/court.css" />
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">Sedena · Acta Diurna</div>
      <nav class="nav">
        <a href="/">Live Court</a>
        <a href="/report" class="active">Acta Diurna</a>
      </nav>
    </header>

    <main class="court-stage">
      <section class="sealed-scroll" id="sealed-scroll">
        <button type="button" class="seal-btn" id="break-seal-btn">
          <span class="wax-seal" aria-hidden="true">
            <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
              <circle cx="18" cy="18" r="15" stroke="currentColor" stroke-width="1.5" stroke-dasharray="3 2" />
              <text x="18" y="23" text-anchor="middle" fill="currentColor" font-family="Times New Roman, serif" font-size="16" font-weight="bold">S</text>
            </svg>
          </span>
          <span class="seal-caption">A message from the night watch</span>
          <span class="cta">Break the seal</span>
        </button>
      </section>

      <article class="edict" id="edict" hidden>
        <div class="edict-controls">
          <button type="button" class="edict-btn" id="hear-btn">Hear the herald</button>
          <button type="button" class="edict-btn" id="stop-btn">Stop</button>
        </div>
        <div id="edict-body">
          <h1>ACTA DIURNA · ${esc(facts.date)}</h1>
          <p class="edict-greet">Ave. The watch reports:</p>
          ${lead ? `<p>${esc(lead)}</p>` : ""}

          <h2>Fires put out (${facts.firesPutOut.length})</h2>
          <ul>${putOutItems}</ul>

          <h2>Fires prevented (${facts.firesPrevented.fixed.length} of ${facts.firesPrevented.found} found)</h2>
          <ul>${preventedItems}</ul>

          <h2>Left for you (${facts.leftForYou.length})</h2>
          <ul>${leftItems}</ul>

          <h2>Caught myself (${facts.caughtMyself.length})</h2>
          <ul>${caughtItems}</ul>

          <h2>Restarts (${facts.restarts.length})</h2>
          <ul>${restartItems}</ul>

          <h2>Cost</h2>
          <ul>
            <li>Total spend: $${facts.cost.totalUsd.toFixed(4)} / $${facts.budgetUsd.toFixed(2)} budget (${facts.cost.calls} model call(s): investigator $${facts.cost.byWho.investigator.toFixed(4)}, fixer $${facts.cost.byWho.fixer.toFixed(4)}, reporter $${facts.cost.byWho.reporter.toFixed(4)})</li>
            <li>Uptime: ${fmtDuration(facts.uptimeMs)} (active ${fmtDuration(facts.activeMs)}, idle ${fmtDuration(facts.idleMs)}, ${facts.heartbeats} heartbeat(s))</li>
          </ul>

          <div class="edict-close">
            <p>The watch ends. Vale.</p>
            <ul>${prLinks}</ul>
          </div>
        </div>
      </article>
    </main>
  </div>

  <script>
    const sealed = document.getElementById("sealed-scroll");
    const edict = document.getElementById("edict");
    const breakBtn = document.getElementById("break-seal-btn");
    const hearBtn = document.getElementById("hear-btn");
    const stopBtn = document.getElementById("stop-btn");

    breakBtn.addEventListener("click", () => {
      sealed.classList.add("is-breaking");
      const open = () => {
        sealed.hidden = true;
        edict.hidden = false;
        edict.classList.add("is-unrolling");
      };
      if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) open();
      else setTimeout(open, 220);
    });

    hearBtn.addEventListener("click", () => {
      if (!("speechSynthesis" in window)) return;
      window.speechSynthesis.cancel();
      const text = document.getElementById("edict-body").innerText;
      const utterance = new SpeechSynthesisUtterance(text);
      window.speechSynthesis.speak(utterance);
    });

    stopBtn.addEventListener("click", () => {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    });
  </script>
</body>
</html>
`;
}
