/**
 * Spec 08 · The court: dignified morning report first (`GET /`, `GET /report`), full-screen emperor courtroom
 * (`GET /court`, `/court-assets/emperor-throne.mp4`), `GET /api/status`, and `GET /court.css`, using `web/`'s
 * palette, fonts, borders, `/sedena-mark.png`, and office names (Vigil, Quaestor, Faber, Censor, Aedile, Scriba).
 */
import { readdir, readFile } from "node:fs/promises";
import { Ledger, type ItemRecord } from "../ledger/ledger.ts";
import { verifyLogChain } from "../ledger/verify.ts";
import { readRunLog, type LogEntry } from "../resume/analyze.ts";
import { resolveRootDir, resolveWithin, safeBasename } from "../safety/paths.ts";
import { scrub } from "../safety/scrub.ts";
import type { Fetch } from "../tools/sonar.ts";
import type { CheckResult, LocalChecks } from "../verify/verifier.ts";
import type { DiagnosisEvidence } from "../workflow/item.ts";
import { collectReportFacts, reportFileFor, type ReportFacts } from "./reporter.ts";
import { localDateString } from "./scheduler.ts";

export type DisplayCheckStatus = "passed" | "failed" | "not checked";

export interface CourtStage {
  readonly name: "investigate" | "fix" | "verify" | "pr" | "gate";
  readonly office: "Quaestor" | "Faber" | "Censor" | "PR" | "Gate";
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
  readonly sonarStatus: string;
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

export interface CourtLiveSummary {
  readonly uptimeMs: number;
  readonly totalRawErrors: number;
  readonly uniqueIncidents: number;
  readonly dedupPct: number;
  readonly prsOpened: number;
  readonly check4Passed: number;
  readonly check4Failed: number;
  readonly check4NotChecked: number;
  readonly siblingsFound: number;
  readonly siblingsFixed: number;
  readonly spendUsd: number;
  readonly budgetUsd: number;
  readonly ledgerHashCount: number;
  readonly ledgerLegacyLines: number;
  readonly ledgerLogOk: boolean;
}

export interface CourtQualityMetrics {
  readonly sedena: {
    readonly projectKey: string;
    readonly source: "live_sonarcloud" | "verified_baseline";
    readonly sonarCoveragePct: number;
    readonly localLineCoveragePct: number;
    readonly duplicationsPct: number;
    readonly hotspotsReviewedPct: number;
    readonly bugs: number;
    readonly vulnerabilities: number;
    readonly codeSmells: number;
  };
  readonly demoShop: {
    readonly projectKey: string;
    readonly source: "live_sonarcloud" | "verified_baseline";
    readonly sonarCoveragePct: number;
    readonly openIssues: number;
    readonly localRoutesCoveragePct: number;
  };
  readonly checkedAt: string;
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
  readonly liveSummary: CourtLiveSummary;
  readonly qualityMetrics: CourtQualityMetrics;
}

export const COURT_CSS = `/* Sedena court stylesheet (tokens, typography, rails, and grid geometry from web/src/styles/global.css) */
:root {
  color-scheme: light;
  --bg: rgb(224, 224, 224);
  --dark: rgb(25, 26, 30);
  --accent: rgb(58, 59, 63);
  --border: rgb(148, 152, 158);
  --dark-60: rgba(25, 26, 30, 0.6);
  --dark-4: rgba(25, 26, 30, 0.04);
  --surface-inverse: rgb(25, 26, 30);
  --on-inverse: rgb(224, 224, 224);
  --light-60: rgba(224, 224, 224, 0.6);
  --light-18: rgba(224, 224, 224, 0.18);
  --parchment: rgb(244, 237, 222);
  --parchment-roll: rgb(229, 217, 192);
  --parchment-finial: rgb(140, 114, 78);
  --parchment-ink: rgb(25, 26, 30);
  --parchment-muted: rgb(74, 71, 64);
  --parchment-border: rgb(176, 166, 145);
  --parchment-tint: rgba(25, 26, 30, 0.035);
  --ok: #246b42;
  --bad: #a83232;
  --warn: #8c6514;
  --font-serif: "Times New Roman", Times, serif;
  --font-sans: "Geist Sans", ui-sans-serif, system-ui, sans-serif;
  --font-mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --max-w: 1600px;
  --pad-x: 60px;
  --nav-h: 80px;
  --bar-pad-x: 80px;
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: rgb(18, 19, 22);
  --dark: rgb(228, 228, 228);
  --accent: rgb(163, 164, 168);
  --border: rgb(64, 67, 74);
  --dark-60: rgba(0, 0, 0, 0.6);
  --dark-4: rgba(228, 228, 228, 0.05);
  --surface-inverse: rgb(18, 19, 22);
  --on-inverse: rgb(228, 228, 228);
  --ok: #5ec47f;
  --bad: #e36d6d;
  --warn: #e8c468;
}
@media (max-width: 1199.98px) {
  :root { --pad-x: 32px; --bar-pad-x: 32px; }
}
@media (max-width: 809.98px) {
  :root { --pad-x: 16px; --nav-h: 64px; --bar-pad-x: 16px; }
}
*, *::before, *::after { box-sizing: border-box; margin: 0; }
html { scroll-padding-top: var(--nav-h); }
body {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: var(--bg);
  color: var(--dark);
  font-family: var(--font-sans);
  font-size: 16px;
  line-height: 1.4;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
main { flex: 1 0 auto; }
a { color: inherit; text-decoration: none; }
button { font: inherit; color: inherit; padding: 0; border: 0; background: none; cursor: pointer; }
ul, ol { padding: 0; list-style: none; }
:focus-visible { outline: 2px solid var(--dark); outline-offset: 3px; }
::selection { background: var(--dark); color: var(--bg); }

/* Page rails (matching web/src/styles/global.css) */
.rails {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  max-width: var(--max-w);
  margin-inline: auto;
  pointer-events: none;
}
.rails::before, .rails::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--border);
}
.rails::before { left: var(--pad-x); }
.rails::after { right: var(--pad-x); }

/* Navbar */
.navbar {
  position: fixed;
  top: 0;
  right: 0;
  left: 0;
  z-index: 1000;
  height: var(--nav-h);
  background: var(--bg);
  border-bottom: 1px solid var(--border);
}
.navbar-inner {
  display: flex;
  align-items: center;
  gap: 24px;
  max-width: var(--max-w);
  height: 100%;
  margin: 0 auto;
  padding: 0 var(--bar-pad-x);
}
.navbar-left { display: flex; flex: 1; }
.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--dark);
  font-family: var(--font-serif);
  font-size: 24px;
  line-height: 1.2;
  letter-spacing: -0.03em;
}
.brand-mark {
  display: inline-block;
  flex-shrink: 0;
  width: 32px;
  height: 24px;
  background-color: currentColor;
  -webkit-mask: url("/sedena-mark.png") center / contain no-repeat;
  mask: url("/sedena-mark.png") center / contain no-repeat;
}
.navbar-links { display: flex; gap: 20px; }
.navbar-link {
  font-size: 16px;
  font-weight: 500;
  letter-spacing: -0.02em;
  color: var(--dark);
  padding: 4px 0;
  border-bottom: 1px solid transparent;
  transition: opacity 0.2s ease, border-color 0.2s ease;
}
.navbar-link:hover { opacity: 0.6; }
.navbar-link[aria-current="page"] { border-bottom-color: var(--dark); }
.navbar-right { display: flex; flex: 1; justify-content: flex-end; align-items: center; gap: 10px; }

.theme-toggle {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border: 1px solid var(--dark);
  color: var(--dark);
  transition: background-color 0.2s ease;
}
.theme-toggle:hover { background: var(--dark-4); }
.theme-toggle svg { width: 18px; height: 18px; }
.theme-toggle .icon-sun, :root[data-theme="dark"] .theme-toggle .icon-moon { display: none; }
:root[data-theme="dark"] .theme-toggle .icon-sun { display: block; }

@media (max-width: 809.98px) {
  .navbar-links { display: none; }
}

/* Typography & bracketed labels */
.label { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 4px; }
.label-s {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 400;
  text-transform: uppercase;
  letter-spacing: 0.02em;
  color: var(--accent);
}
.mono { font-family: var(--font-mono); font-size: 12px; }
.h1, .h2, .h3, .h4 { font-family: var(--font-serif); font-weight: 400; }
.h1 { font-size: 56px; line-height: 1.08; letter-spacing: -0.03em; color: var(--dark); }
.h2 { font-size: 40px; line-height: 1.08; letter-spacing: -0.03em; color: var(--dark); }
.h4 { font-size: 24px; line-height: 1.2; letter-spacing: -0.03em; color: var(--dark); }
.body-m { font-family: var(--font-sans); font-size: 16px; line-height: 1.45; color: var(--accent); }
.text-dark { color: var(--dark); }

/* Two-box rolling buttons matching web/src/components/Button.astro */
.btn { display: inline-flex; gap: 2px; flex-shrink: 0; vertical-align: top; }
.btn-box { display: inline-flex; align-items: center; justify-content: center; height: 44px; }
.btn-main { padding: 0 20px; }
.btn-arrow { width: 44px; }
.btn-text { font-family: var(--font-sans); font-weight: 500; font-size: 15px; line-height: 1; letter-spacing: -0.02em; }
.btn--primary-dark .btn-box { background: var(--dark); color: var(--bg); }
.btn--secondary-light .btn-box { background: transparent; border: 1px solid var(--dark); color: var(--dark); }
.btn--parchment .btn-box { background: var(--parchment-ink); color: var(--parchment); }
.btn--parchment-outline .btn-box { background: transparent; border: 1px solid var(--parchment-ink); color: var(--parchment-ink); }
.btn-roll { display: block; height: 16px; overflow: hidden; }
.btn-roll-track { display: flex; flex-direction: column; gap: 20px; transition: transform 0.45s var(--ease-out); }
.btn-roll-copy { display: block; height: 16px; white-space: nowrap; }
.btn-arrow-clip { display: block; width: 16px; height: 16px; overflow: hidden; }
.btn-arrow-track { display: flex; gap: 20px; transform: translateX(-36px); transition: transform 0.45s var(--ease-out); }
.btn-arrow-track svg { flex-shrink: 0; width: 16px; height: 16px; }
.btn:focus-visible .btn-roll-track { transform: translateY(-36px); }
.btn:focus-visible .btn-arrow-track { transform: translateX(0); }
@media (hover: hover) {
  .btn:hover .btn-roll-track { transform: translateY(-36px); }
  .btn:hover .btn-arrow-track { transform: translateX(0); }
}
@media (prefers-reduced-motion: reduce) {
  .btn-roll-track, .btn-arrow-track { transition: none; }
}

.navbar--court {
  background: rgba(18, 19, 22, 0.72);
  backdrop-filter: blur(8px);
}
.tag { font-family: var(--font-mono); font-size: 11px; padding: 3px 8px; border: 1px solid var(--border); text-transform: uppercase; letter-spacing: 0.03em; color: var(--accent); }
.tag--ok { color: var(--ok); border-color: var(--ok); }
.tag--bad { color: var(--bad); border-color: var(--bad); }
.tag--warn { color: var(--warn); border-color: var(--warn); }

/* Full-screen courtroom (/court): video clearly visible with subtle bottom gradient scrim only */
.courtroom-page {
  background:
    radial-gradient(ellipse at 50% 24%, rgba(68, 72, 82, 0.35) 0%, transparent 65%),
    linear-gradient(180deg, rgb(22, 23, 27) 0%, rgb(14, 15, 18) 100%);
  color: rgb(228, 228, 228);
}
.throne-backdrop {
  position: fixed;
  inset: 0;
  z-index: 0;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  pointer-events: none;
  background:
    radial-gradient(ellipse at 50% 24%, rgba(68, 72, 82, 0.35) 0%, transparent 65%),
    linear-gradient(180deg, rgb(22, 23, 27) 0%, rgb(14, 15, 18) 100%);
}
.throne-video {
  position: absolute;
  inset: 0;
  width: 100vw;
  height: 100vh;
  object-fit: cover;
  object-position: 28% center;
  opacity: 1;
}
.throne-video[hidden], .throne-video.is-fallback { display: none; }
.throne-scrim {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(90deg, transparent 0%, rgba(12, 13, 16, 0.14) 38%, rgba(12, 13, 16, 0.72) 100%),
    linear-gradient(180deg, rgba(12, 13, 16, 0.28) 0%, transparent 18%, transparent 62%, rgba(12, 13, 16, 0.84) 100%);
}
@media (prefers-reduced-motion: reduce) {
  .throne-video { opacity: 0.92; }
}

/* Right-staged frosted-glass metrics card + slim command bar */
.command-dock {
  position: fixed;
  right: var(--pad-x);
  bottom: 24px;
  top: calc(var(--nav-h) + 16px);
  z-index: 40;
  width: min(600px, calc(100vw - 2 * var(--pad-x)));
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 10px;
  pointer-events: none;
}
.command-dock > * { pointer-events: auto; }
.metrics-glass {
  background: rgba(18, 19, 22, 0.78);
  border: 1px solid rgba(163, 164, 168, 0.35);
  backdrop-filter: blur(14px);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.metrics-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.metrics-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.metric-pill {
  padding: 8px 10px;
  border: 1px solid rgba(163, 164, 168, 0.24);
  background: rgba(228, 228, 228, 0.04);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.metric-pill-k {
  font-family: var(--font-mono);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: rgb(163, 164, 168);
}
.metric-pill-v {
  font-family: var(--font-mono);
  font-size: 12px;
  color: rgb(236, 236, 238);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.quality-strip {
  border-top: 1px solid rgba(163, 164, 168, 0.24);
  padding-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.quality-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  font-family: var(--font-mono);
  font-size: 11px;
  color: rgb(220, 222, 226);
}
.quality-key { color: rgb(163, 164, 168); }
@media (max-width: 809.98px) {
  .command-dock {
    left: var(--pad-x);
    right: var(--pad-x);
    width: auto;
    bottom: 12px;
  }
  .metrics-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.command-bar {
  background: rgba(18, 19, 22, 0.84);
  border: 1px solid rgba(163, 164, 168, 0.35);
  backdrop-filter: blur(14px);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.command-bar-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.command-status { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.command-count { font-family: var(--font-serif); font-size: 20px; color: rgb(228, 228, 228); letter-spacing: -0.02em; }
.command-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.cmd-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  padding: 0 14px;
  border: 1px solid var(--border);
  color: rgb(228, 228, 228);
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 500;
  letter-spacing: -0.01em;
  background: rgba(228, 228, 228, 0.05);
  transition: background-color 0.2s ease, border-color 0.2s ease;
}
.cmd-btn:hover { background: rgba(228, 228, 228, 0.14); border-color: rgb(228, 228, 228); }
.cmd-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.cmd-btn--primary { background: rgb(228, 228, 228); color: rgb(18, 19, 22); border-color: rgb(228, 228, 228); }
.cmd-btn--primary:hover { background: rgb(206, 206, 206); border-color: rgb(206, 206, 206); }
.order-form { display: flex; gap: 8px; align-items: center; }
.order-form[hidden] { display: none; }
.order-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 12px;
  background: rgba(12, 13, 16, 0.85);
  border: 1px solid var(--border);
  color: rgb(228, 228, 228);
  font-family: var(--font-mono);
  font-size: 12px;
}
.command-feedback {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--accent);
  min-height: 16px;
}
.command-feedback--ok { color: var(--ok); }
.command-feedback--bad { color: var(--bad); }
.court-drawer {
  background: rgba(18, 19, 22, 0.94);
  border: 1px solid var(--border);
  backdrop-filter: blur(12px);
  max-height: 46vh;
  overflow-y: auto;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.court-drawer[hidden] { display: none; }
.drawer-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.drawer-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.drawer-item:last-child { border-bottom: 0; padding-bottom: 0; }
.drawer-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.drawer-links { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.drawer-links a { font-family: var(--font-mono); font-size: 11px; color: rgb(228, 228, 228); text-decoration: underline; }

/* Main container inside rails */
.court-wrap {
  position: relative;
  z-index: 2;
  width: 100%;
  max-width: var(--max-w);
  margin: 0 auto;
  padding: var(--nav-h) var(--pad-x) 0;
}

/* Court footer strip */
.court-footer {
  position: relative;
  z-index: 10;
  background: var(--surface-inverse);
  color: var(--on-inverse);
  border-top: 1px solid var(--border);
}
.court-footer-inner {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px 24px;
  max-width: var(--max-w);
  margin: 0 auto;
  padding: 18px var(--bar-pad-x);
}
.court-footer .label-s { color: var(--light-60); }
.court-footer-links { display: flex; gap: 20px; }
.court-footer-links a { color: var(--on-inverse); }
.court-footer-links a:hover { opacity: 0.7; }

/* Roman edict scroll (/ and /report) */
.court-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 24px;
  padding: 36px 20px 64px;
}
.stage-head {
  width: min(880px, 100%);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border);
}
.stage-head-meta { display: flex; flex-direction: column; gap: 4px; }

/* Parchment scroll rollers */
.scroll-roller {
  position: relative;
  height: 20px;
  background: linear-gradient(180deg, var(--parchment-roll) 0%, rgb(249, 244, 232) 45%, rgb(208, 194, 165) 100%);
  border-bottom: 1px solid var(--parchment-border);
}
.scroll-roller::before, .scroll-roller::after {
  content: "";
  position: absolute;
  top: 3px;
  bottom: 3px;
  width: 10px;
  background: var(--parchment-finial);
  border: 1px solid rgba(25, 26, 30, 0.35);
}
.scroll-roller::before { left: 8px; }
.scroll-roller::after { right: 8px; }
.scroll-roller--bottom {
  background: linear-gradient(0deg, var(--parchment-roll) 0%, rgb(249, 244, 232) 45%, rgb(208, 194, 165) 100%);
  border-bottom: 0;
  border-top: 1px solid var(--parchment-border);
}

/* Roman edict sheet */
.edict {
  width: min(880px, 100%);
  background: var(--parchment);
  color: var(--parchment-ink);
  border: 1px solid var(--parchment-border);
  box-shadow: 0 28px 70px rgba(0, 0, 0, 0.48);
  font-family: var(--font-serif);
}
.edict-inner {
  padding: 28px 44px 44px;
  background:
    linear-gradient(90deg, transparent 24px, rgba(176, 166, 145, 0.25) 24px, rgba(176, 166, 145, 0.25) 25px, transparent 25px),
    linear-gradient(90deg, transparent calc(100% - 25px), rgba(176, 166, 145, 0.25) calc(100% - 25px), rgba(176, 166, 145, 0.25) calc(100% - 24px), transparent calc(100% - 24px));
}
@media (max-width: 809.98px) {
  .edict-inner { padding: 20px 24px 32px; }
}
.edict :focus-visible { outline-color: var(--parchment-ink); }
.edict-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--parchment-border);
  margin-bottom: 24px;
}
.edict-bar-meta { display: flex; flex-direction: column; gap: 4px; }
.edict-bar .label-s { color: var(--parchment-muted); }
.edict-controls { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.edict-head { padding-bottom: 20px; border-bottom: 1px solid var(--parchment-border); }
.edict h1 { font-size: 44px; line-height: 1.06; letter-spacing: -0.03em; font-weight: 400; margin-bottom: 10px; }
.edict-greet { font-style: italic; font-size: 21px; color: var(--parchment-muted); margin-bottom: 14px; }
@media (max-width: 809.98px) { .edict h1 { font-size: 32px; } }
.edict-lead {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.55;
  padding: 14px 16px;
  border: 1px solid var(--parchment-border);
  background: var(--parchment-tint);
}
.edict-lead .label-s { color: var(--parchment-muted); }

/* Parchment architectural summary grids */
.edict-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border-bottom: 1px solid var(--parchment-border);
}
.edict-grid > * {
  min-width: 0;
  padding: 14px 14px;
  border-right: 1px solid var(--parchment-border);
}
.edict-grid > *:last-child { border-right: 0; }
.edict-stat-val { font-family: var(--font-serif); font-size: 24px; line-height: 1.15; margin: 4px 0 3px; color: var(--parchment-ink); }
.edict-stat-sub, .edict-grid .label-s { color: var(--parchment-muted); font-family: var(--font-mono); font-size: 11px; }
.edict-offices {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  border-bottom: 1px solid var(--parchment-border);
  background: var(--parchment-tint);
}
.edict-office-cell {
  padding: 10px 10px;
  border-right: 1px solid var(--parchment-border);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.edict-office-cell:last-child { border-right: 0; }
.edict-office-roman { font-family: var(--font-serif); font-size: 16px; color: var(--parchment-ink); }
.edict-office-role { font-family: var(--font-mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--parchment-muted); }
@media (max-width: 809.98px) {
  .edict-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .edict-grid > *:nth-child(2n) { border-right: 0; }
  .edict-grid > *:nth-child(-n+2) { border-bottom: 1px solid var(--parchment-border); }
  .edict-offices { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .edict-office-cell:nth-child(3n) { border-right: 0; }
  .edict-office-cell:nth-child(-n+3) { border-bottom: 1px solid var(--parchment-border); }
}

.edict-section { border-bottom: 1px solid var(--parchment-border); padding: 20px 0; }
.edict-section-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.edict-section-title { display: flex; align-items: baseline; gap: 10px; }
.edict-numeral { font-family: var(--font-mono); font-size: 12px; color: var(--parchment-muted); letter-spacing: 0.05em; }
.edict-section h2 { font-size: 24px; font-weight: 400; letter-spacing: -0.02em; }
.edict-office { font-family: var(--font-mono); font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--parchment-muted); }
.edict-list { display: flex; flex-direction: column; gap: 10px; }
.edict-list li { font-family: var(--font-sans); font-size: 14px; line-height: 1.5; padding: 10px 14px; border-left: 2px solid var(--parchment-border); background: var(--parchment-tint); }
.edict-item-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 4px; }
.edict-tag { font-family: var(--font-mono); font-size: 11px; padding: 1px 6px; border: 1px solid var(--parchment-border); text-transform: uppercase; letter-spacing: 0.03em; color: var(--parchment-muted); }
.edict-tag--ok { color: #1f5c38; border-color: #1f5c38; }
.edict-tag--bad { color: #8a1e1e; border-color: #8a1e1e; }
.edict-tag--warn { color: #7a5610; border-color: #7a5610; }
.edict-meta { font-family: var(--font-mono); font-size: 12px; color: var(--parchment-muted); margin-top: 4px; }
.edict-dossier { margin-top: 8px; border-top: 1px dashed var(--parchment-border); padding-top: 6px; }
.edict-dossier summary { cursor: pointer; font-family: var(--font-mono); font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--parchment-muted); }
.edict-dossier-body { margin-top: 6px; display: flex; flex-direction: column; gap: 3px; font-family: var(--font-mono); font-size: 12px; color: var(--parchment-muted); }
.edict a { color: rgb(115, 24, 24); text-decoration: underline; text-underline-offset: 2px; }
.edict-close { padding-top: 22px; display: flex; flex-direction: column; gap: 14px; }
.edict-close-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.edict-vale { font-size: 24px; font-style: italic; color: var(--parchment-ink); }
`;

const BRAND_MARK_HTML = `<span class="brand-mark" aria-hidden="true"></span>`;
const ARROW_RIGHT_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" stroke-width="1.5"/></svg>`;
const ARROW_UP_RIGHT_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 11.5L11.5 4.5M6 4.5h5.5V10" stroke="currentColor" stroke-width="1.5"/></svg>`;
const MOON_SVG = `<svg class="icon-moon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" stroke="currentColor" stroke-width="1.6"/></svg>`;
const SUN_SVG = `<svg class="icon-sun" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="1.6"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4" stroke="currentColor" stroke-width="1.6"/></svg>`;
const EXTERNAL_LINK_ATTRS = 'target="_blank" rel="noopener noreferrer"';
const NOT_CHECKED_LABEL = "not checked";

const esc = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function safeHref(url?: string): string | undefined {
  if (!url) return undefined;
  return /^https?:\/\//i.test(url) ? url : undefined;
}

function renderExternalLink(url: string, label = url): string {
  const safe = safeHref(url);
  if (!safe) return esc(label);
  return `<a href="${esc(safe)}" ${EXTERNAL_LINK_ATTRS}>${esc(label)}</a>`;
}

function displayCheck(c?: CheckResult): DisplayCheckStatus {
  if (!c || c.status === "not_checked") return NOT_CHECKED_LABEL;
  return c.status;
}

export function prUrlOf(item: ItemRecord): string | undefined {
  if (item.prUrl) return item.prUrl;
  for (const key of ["pr_2", "pr_1"]) {
    const pr = item.evidence[key] as { url?: string; skipped?: string } | undefined;
    if (pr?.url && pr.skipped === undefined) return pr.url;
  }
  return undefined;
}

function stagesOf(item: ItemRecord): { currentStep: string; steps: CourtStage[]; attempt: number } {
  const attempt = item.evidence["fix_2"] && (item.evidence["fix_2"] as { skipped?: string }).skipped === undefined ? 2 : 1;
  const order: Array<{ name: CourtStage["name"]; office: CourtStage["office"] }> =
    item.kind === "incident"
      ? [
          { name: "investigate", office: "Quaestor" },
          { name: "fix", office: "Faber" },
          { name: "verify", office: "Censor" },
          { name: "pr", office: "PR" },
          { name: "gate", office: "Gate" }
        ]
      : [
          { name: "fix", office: "Faber" },
          { name: "verify", office: "Censor" },
          { name: "pr", office: "PR" },
          { name: "gate", office: "Gate" }
        ];
  const stepKey = (name: CourtStage["name"]) => (name === "investigate" ? "investigate" : `${name}_${attempt}`);
  const activeMap: Record<string, CourtStage["name"]> = {
    investigating: "investigate",
    fixing: "fix",
    verifying: "verify",
    opening_pr: "pr",
    checking_gate: "gate"
  };

  const steps: CourtStage[] = order.map(({ name, office }) => {
    const key = stepKey(name);
    const ev = item.evidence[key] as { skipped?: string } | undefined;
    if (item.evidence[`${key}_error`] !== undefined) return { name, office, status: "failed" };
    if (item.stepsDone.includes(key)) return { name, office, status: ev?.skipped ? "skipped" : "done" };
    if (activeMap[item.state] === name) return { name, office, status: "active" };
    return { name, office, status: "pending" };
  });

  const active = steps.find((s) => s.status === "active" || s.status === "failed");
  const currentStep = active ? active.name : item.state;
  return { currentStep, steps, attempt };
}

function sonarSummaryOf(inv?: DiagnosisEvidence): string {
  if (!inv) return NOT_CHECKED_LABEL;
  if (inv.sonar.status === "found") return `${inv.sonar.ruleKey} (${inv.sonar.issueKey})`;
  return `not_checked: ${inv.sonar.reason}`;
}

const SEDENA_PROJECT_KEY = "Iamritupatil_Sedena";
const DEMO_SHOP_PROJECT_KEY = "iamritupatil_Sedena-demo-shop";
const QUALITY_CACHE_TTL_MS = 5 * 60_000;

const VERIFIED_QUALITY_BASELINE: Omit<CourtQualityMetrics, "checkedAt"> = {
  sedena: {
    projectKey: SEDENA_PROJECT_KEY,
    source: "verified_baseline",
    sonarCoveragePct: 80.5,
    localLineCoveragePct: 85.75,
    duplicationsPct: 0.0,
    hotspotsReviewedPct: 100.0,
    bugs: 2,
    vulnerabilities: 27,
    codeSmells: 10
  },
  demoShop: {
    projectKey: DEMO_SHOP_PROJECT_KEY,
    source: "verified_baseline",
    sonarCoveragePct: 47.6,
    openIssues: 16,
    localRoutesCoveragePct: 75.78
  }
};

let qualityCache: { readonly expiresAt: number; readonly value: CourtQualityMetrics } | undefined;

function parseMetricNumber(measures: ReadonlyArray<{ metric?: string; value?: string }> | undefined, key: string): number | undefined {
  const raw = measures?.find((m) => m.metric === key)?.value;
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

async function fetchProjectMeasures(
  projectKey: string,
  metricKeys: string,
  fetchFn: Fetch,
  headers: Record<string, string>
): Promise<ReadonlyArray<{ metric?: string; value?: string }> | undefined> {
  const url = `https://sonarcloud.io/api/measures/component?component=${encodeURIComponent(projectKey)}&metricKeys=${encodeURIComponent(metricKeys)}`;
  const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(2000) });
  if (!res.ok) return undefined;
  const data = (await res.json()) as { component?: { measures?: Array<{ metric?: string; value?: string }> } };
  return data.component?.measures;
}

async function fetchOpenIssueTotal(projectKey: string, fetchFn: Fetch, headers: Record<string, string>): Promise<number | undefined> {
  const url = `https://sonarcloud.io/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=1`;
  const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(2000) });
  if (!res.ok) return undefined;
  const data = (await res.json()) as { total?: unknown };
  return typeof data.total === "number" && Number.isFinite(data.total) ? data.total : undefined;
}

export async function collectQualityMetrics(
  options: { readonly fetch?: Fetch; readonly token?: string; readonly now?: () => number; readonly skipNetwork?: boolean } = {}
): Promise<CourtQualityMetrics> {
  const nowMs = options.now?.() ?? Date.now();
  const useCache = options.fetch === undefined;
  if (useCache && qualityCache && nowMs < qualityCache.expiresAt) {
    return qualityCache.value;
  }

  const checkedAt = new Date(nowMs).toISOString();
  const skipNetwork = options.skipNetwork ?? (options.fetch === undefined && Boolean(process.env["VITEST"]));
  if (skipNetwork) {
    return { ...VERIFIED_QUALITY_BASELINE, checkedAt };
  }

  const fetchFn = options.fetch ?? fetch;
  const token = options.token ?? process.env["SONAR_TOKEN"]?.trim();
  const headers: Record<string, string> = {
    accept: "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {})
  };

  let sedena = VERIFIED_QUALITY_BASELINE.sedena;
  let demoShop = VERIFIED_QUALITY_BASELINE.demoShop;

  try {
    const [sedenaMeasures, demoMeasures, demoOpenTotal] = await Promise.all([
      fetchProjectMeasures(SEDENA_PROJECT_KEY, "coverage,duplicated_lines_density,security_hotspots_reviewed,bugs,vulnerabilities,code_smells", fetchFn, headers).catch(() => undefined),
      fetchProjectMeasures(DEMO_SHOP_PROJECT_KEY, "coverage", fetchFn, headers).catch(() => undefined),
      fetchOpenIssueTotal(DEMO_SHOP_PROJECT_KEY, fetchFn, headers).catch(() => undefined)
    ]);

    if (sedenaMeasures) {
      sedena = {
        ...sedena,
        source: "live_sonarcloud",
        sonarCoveragePct: parseMetricNumber(sedenaMeasures, "coverage") ?? sedena.sonarCoveragePct,
        duplicationsPct: parseMetricNumber(sedenaMeasures, "duplicated_lines_density") ?? sedena.duplicationsPct,
        hotspotsReviewedPct: parseMetricNumber(sedenaMeasures, "security_hotspots_reviewed") ?? sedena.hotspotsReviewedPct,
        bugs: parseMetricNumber(sedenaMeasures, "bugs") ?? sedena.bugs,
        vulnerabilities: parseMetricNumber(sedenaMeasures, "vulnerabilities") ?? sedena.vulnerabilities,
        codeSmells: parseMetricNumber(sedenaMeasures, "code_smells") ?? sedena.codeSmells
      };
    }

    if (demoMeasures) {
      demoShop = {
        ...demoShop,
        source: "live_sonarcloud",
        sonarCoveragePct: parseMetricNumber(demoMeasures, "coverage") ?? demoShop.sonarCoveragePct,
        openIssues: demoOpenTotal ?? demoShop.openIssues
      };
    }
  } catch {
    // Graceful fallback to verified baseline when offline or rate-limited.
  }

  const value: CourtQualityMetrics = { sedena, demoShop, checkedAt };
  if (useCache) {
    qualityCache = { expiresAt: nowMs + QUALITY_CACHE_TTL_MS, value };
  }
  return value;
}

export async function collectCourtStatus(runsDir: string, budgetUsd = 3): Promise<CourtStatus> {
  const [facts, items, entries, verification, qualityMetrics] = await Promise.all([
    collectReportFacts(runsDir, { budgetUsd }),
    new Ledger(runsDir).list(),
    readRunLog(runsDir),
    verifyLogChain(runsDir),
    collectQualityMetrics()
  ]);
  const lastHeartbeat = [...entries].reverse().find((e) => e.event === "heartbeat")?.at ?? null;

  const mapped: CourtItem[] = items.map((item) => {
    const { currentStep, steps, attempt } = stagesOf(item);
    const ver = item.evidence[`verify_${attempt}`] as LocalChecks | undefined;
    const gate = item.evidence[`gate_${attempt}`] as { qualityGate?: CheckResult; skipped?: string } | undefined;
    const inv = item.evidence["investigate"] as DiagnosisEvidence | undefined;
    const summary = item.error
      ? `${item.error.type}: ${item.error.message}${item.error.url ? ` on ${item.error.url}` : ""}`
      : inv?.diagnosis.cause ?? item.id;
    const prUrl = prUrlOf(item);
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
      sonarStatus: scrub(sonarSummaryOf(inv)),
      checks: {
        failsOnBase: displayCheck(ver?.failsOnBase),
        passesOnFix: displayCheck(ver?.passesOnFix),
        fullSuite: displayCheck(ver?.fullSuite),
        qualityGate: displayCheck(gate?.skipped ? undefined : gate?.qualityGate),
        anticheat: ver ? (ver.anticheat.length === 0 ? "clean" : ver.anticheat.map((h) => h.rule).join(", ")) : NOT_CHECKED_LABEL
      },
      rejections: (item.rejections ?? []).map((r) => ({ step: r.step, reasons: r.reasons })),
      ...(prUrl ? { prUrl } : {}),
      costUsd: item.costUsd ?? 0,
      updatedAt: item.updatedAt
    };
  });

  const sweepQueue = items
    .filter((i) => i.kind === "sweep")
    .map((i) => {
      const inv = i.evidence["investigate"] as DiagnosisEvidence | undefined;
      const ruleKey = inv?.sonar.status === "found" ? inv.sonar.ruleKey : undefined;
      const prUrl = prUrlOf(i);
      return {
        id: i.id,
        ...(i.parentId ? { parentId: i.parentId } : {}),
        ...(i.issueKey ? { issueKey: i.issueKey } : {}),
        state: i.state,
        file: inv?.diagnosis.files[0] ?? "?",
        ...(ruleKey ? { ruleKey } : {}),
        ...(prUrl ? { prUrl } : {})
      };
    });

  const incidentItems = mapped.filter((i) => i.kind === "incident");
  const totalRawErrors = incidentItems.reduce((sum, i) => sum + i.count, 0);
  const uniqueIncidents = incidentItems.length;
  const dedupPct = totalRawErrors > 0 ? Number((((totalRawErrors - uniqueIncidents) / totalRawErrors) * 100).toFixed(1)) : 0;
  const prsOpened = mapped.filter(
    (i) =>
      i.state === "pr_opened" ||
      i.state === "pr_merged" ||
      (i.state !== "left_for_you" && i.state !== "left_for_human" && i.state !== "failed" && i.prUrl !== undefined)
  ).length;
  const check4Passed = mapped.filter((i) => i.checks.qualityGate === "passed").length;
  const check4Failed = mapped.filter((i) => i.checks.qualityGate === "failed").length;
  const check4NotChecked = mapped.length - check4Passed - check4Failed;

  const liveSummary: CourtLiveSummary = {
    uptimeMs: facts.uptimeMs,
    totalRawErrors,
    uniqueIncidents,
    dedupPct,
    prsOpened,
    check4Passed,
    check4Failed,
    check4NotChecked,
    siblingsFound: facts.firesPrevented.found,
    siblingsFixed: facts.firesPrevented.fixed.length,
    spendUsd: facts.cost.totalUsd,
    budgetUsd: facts.budgetUsd,
    ledgerHashCount: verification.hashedLines,
    ledgerLegacyLines: verification.legacyLines,
    ledgerLogOk: verification.ok
  };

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
    sweepQueue,
    liveSummary,
    qualityMetrics
  };
}

export async function resolveReportDate(runsDir: string, requestedDate?: string): Promise<string> {
  if (requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) return requestedDate;
  let names: string[];
  try {
    names = await readdir(resolveRootDir(runsDir));
  } catch {
    return localDateString(new Date());
  }
  const reportDates = names
    .map((n) => /^report-(\d{4}-\d{2}-\d{2})\.md$/.exec(n)?.[1])
    .filter((d): d is string => Boolean(d))
    .sort((a, b) => a.localeCompare(b));
  if (reportDates.length > 0) return reportDates.at(-1)!;
  const logDates = names
    .map((n) => /^night-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(n)?.[1])
    .filter((d): d is string => Boolean(d))
    .sort((a, b) => a.localeCompare(b));
  return logDates.at(-1) ?? localDateString(new Date());
}

async function readExistingLead(runsDir: string, date: string): Promise<string | undefined> {
  let raw: string;
  try {
    const file = resolveWithin(resolveRootDir(runsDir), `report-${safeBasename(date)}.md`);
    raw = await readFile(file, "utf8");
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

function reconcileLeadSpend(lead: string | undefined, cost: ReportFacts["cost"]): string | undefined {
  if (!lead || cost.byWho.reporter <= 0) return lead;
  const preReporter = cost.totalUsd - cost.byWho.reporter;
  return lead.replaceAll(/\$([0-9]+(?:\.[0-9]+)?)/g, (match, rawNum: string) => {
    const value = Number(rawNum);
    if (!Number.isFinite(value)) return match;
    if (Math.abs(value - preReporter) < 0.0005 && Math.abs(value - cost.totalUsd) >= 0.00005) {
      return `$${cost.totalUsd.toFixed(4)}`;
    }
    return match;
  });
}

const fmtDuration = (ms: number) => {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
};

function renderLabel(index: string, title: string): string {
  return `<span class="label"><span class="label-s" aria-hidden="true">[</span><span class="label-s">${esc(index)}</span><span class="label-s" aria-hidden="true">/</span><span class="label-s">${esc(title)}</span><span class="label-s" aria-hidden="true">]</span></span>`;
}

function renderRollingLabel(label: string): string {
  const safe = esc(label);
  return `<span class="btn-box btn-main"><span class="btn-roll btn-text"><span class="btn-roll-track"><span class="btn-roll-copy">${safe}</span><span class="btn-roll-copy" aria-hidden="true">${safe}</span></span></span></span>`;
}

function renderButtonArrow(): string {
  return `<span class="btn-box btn-arrow" aria-hidden="true"><span class="btn-arrow-clip"><span class="btn-arrow-track">${ARROW_RIGHT_SVG}${ARROW_UP_RIGHT_SVG}</span></span></span>`;
}

function renderNavbar(active: "report" | "court", withThemeToggle = false): string {
  const ctaHref = active === "report" ? "/court" : "/";
  const ctaLabel = active === "report" ? "Enter Courtroom" : "Back to Report";
  const navClass = active === "court" ? "navbar navbar--court" : "navbar";
  const themeBtn = withThemeToggle
    ? `<button type="button" class="theme-toggle" id="theme-toggle" aria-pressed="true" aria-label="Toggle color theme">${MOON_SVG}${SUN_SVG}</button>`
    : "";
  return `<header class="${navClass}">
    <div class="navbar-inner">
      <div class="navbar-left">
        <a class="brand" href="/">${BRAND_MARK_HTML}<span>Sedena</span></a>
      </div>
      <nav class="navbar-links" aria-label="Court">
        <a class="navbar-link" href="/"${active === "report" ? ' aria-current="page"' : ""}>Report</a>
        <a class="navbar-link" href="/court"${active === "court" ? ' aria-current="page"' : ""}>Courtroom</a>
      </nav>
      <div class="navbar-right">
        ${themeBtn}
        <a class="btn btn--primary-dark" href="${ctaHref}">${renderRollingLabel(ctaLabel)}${renderButtonArrow()}</a>
      </div>
    </div>
  </header>`;
}

function renderFooter(): string {
  return `<footer class="court-footer">
    <div class="court-footer-inner">
      <span class="label-s">Sedena · Night Watch Court</span>
      <nav class="court-footer-links" aria-label="Footer">
        <a class="label-s" href="/">Report</a>
        <a class="label-s" href="/court">Courtroom</a>
      </nav>
    </div>
  </footer>`;
}

export function renderCourtroomHtml(): string {
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sedena · Courtroom</title>
  <link rel="icon" type="image/png" href="/sedena-mark.png" />
  <link rel="stylesheet" href="/court.css" />
</head>
<body class="courtroom-page">
  <div class="throne-backdrop" aria-hidden="true">
    <video class="throne-video" id="court-video" src="/court-assets/emperor-throne.mp4" autoplay muted loop playsinline preload="metadata"></video>
    <div class="throne-scrim"></div>
  </div>

  ${renderNavbar("court", false)}

  <main class="command-dock" aria-label="Courtroom command bar">
    <section class="metrics-glass" aria-label="Live run and verified quality metrics">
      <div class="metrics-head">
        ${renderLabel("01", "LIVE RUN · runs/")}
        <span class="tag" id="ledger-integrity">verifying log…</span>
      </div>
      <div class="metrics-grid">
        <div class="metric-pill"><span class="metric-pill-k">Uptime</span><span class="metric-pill-v" id="live-uptime">—</span></div>
        <div class="metric-pill"><span class="metric-pill-k">Errors → Dedup</span><span class="metric-pill-v" id="live-dedup">—</span></div>
        <div class="metric-pill"><span class="metric-pill-k">PRs &amp; Check 4</span><span class="metric-pill-v" id="live-prs-gate">—</span></div>
        <div class="metric-pill"><span class="metric-pill-k">Siblings</span><span class="metric-pill-v" id="live-siblings">—</span></div>
        <div class="metric-pill"><span class="metric-pill-k">Spend / Budget</span><span class="metric-pill-v" id="live-spend">—</span></div>
        <div class="metric-pill"><span class="metric-pill-k">Ledger Hashes</span><span class="metric-pill-v" id="live-hashes">—</span></div>
      </div>
      <div class="quality-strip">
        <div class="metrics-head">
          ${renderLabel("02", "REPO QUALITY")}
          <span class="tag" id="quality-source-badge">verified baseline</span>
        </div>
        <div class="quality-row">
          <span class="quality-key">Iamritupatil_Sedena</span>
          <span id="q-sedena">Sonar 80.5% · Local 85.75% · Dup 0.0% · Hotspots 100.0% · B/V/S 2 / 27 / 10</span>
        </div>
        <div class="quality-row">
          <span class="quality-key">iamritupatil_Sedena-demo-shop</span>
          <span id="q-demoshop">Sonar 47.6% · Open 16 · Local routes 75.78%</span>
        </div>
      </div>
    </section>

    <section class="court-drawer" id="court-drawer" hidden>
      <div class="drawer-head">
        ${renderLabel("03", "LEDGER DOSSIER")}
        <span class="label-s" id="drawer-spend">$0.0000 / $3.00</span>
      </div>
      <div id="drawer-items"><div class="label-s">Loading ledger…</div></div>
    </section>

    <section class="command-bar">
      <div class="command-bar-top">
        <div class="command-status">
          ${renderLabel("00", "COURTROOM")}
          <span class="command-count" id="pending-count">Loading…</span>
        </div>
        <div class="command-actions">
          <button type="button" class="cmd-btn" id="btn-recheck">Re-check gates</button>
          <button type="button" class="cmd-btn" id="details-toggle" aria-expanded="false">Details</button>
        </div>
      </div>

      <div class="command-actions">
        <button type="button" class="cmd-btn" id="btn-fix-all">Fix all</button>
        <button type="button" class="cmd-btn cmd-btn--primary" id="btn-approve">Approve verified</button>
        <button type="button" class="cmd-btn" id="btn-leave">Leave</button>
        <button type="button" class="cmd-btn" id="btn-other">Other</button>
      </div>

      <form class="order-form" id="order-form" hidden>
        <input type="text" class="order-input" id="order-input" maxlength="1000" placeholder="Type decree (saved to runs/court-orders.jsonl)…" aria-label="Custom order" />
        <button type="submit" class="cmd-btn cmd-btn--primary" id="order-submit">Send</button>
      </form>

      <div class="command-feedback" id="court-feedback" role="status" aria-live="polite">Standing by.</div>
    </section>
  </main>

  <script>
    const el = (tag, cls, text) => {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const safeHttpUrl = (url) => (typeof url === "string" && /^https?:\\/\\//i.test(url) ? url : null);
    const tagClass = (status) => {
      if (status === "passed" || status === "pr_opened" || status === "pr_merged" || status === "clean") return "tag tag--ok";
      if (status === "failed" || status === "left_for_you") return "tag tag--bad";
      if (status === "checking_gate" || status === "active") return "tag tag--warn";
      return "tag";
    };

    const courtVideo = document.getElementById("court-video");
    if (courtVideo) {
      const useFallback = () => {
        courtVideo.hidden = true;
        courtVideo.classList.add("is-fallback");
      };
      courtVideo.addEventListener("error", useFallback);
      if (courtVideo.error) useFallback();
    }

    const drawer = document.getElementById("court-drawer");
    const detailsToggle = document.getElementById("details-toggle");
    detailsToggle.addEventListener("click", () => {
      drawer.hidden = !drawer.hidden;
      detailsToggle.setAttribute("aria-expanded", String(!drawer.hidden));
    });

    const orderForm = document.getElementById("order-form");
    const orderInput = document.getElementById("order-input");
    document.getElementById("btn-other").addEventListener("click", () => {
      orderForm.hidden = !orderForm.hidden;
      if (!orderForm.hidden) orderInput.focus();
    });

    const feedback = document.getElementById("court-feedback");
    function setFeedback(text, kind) {
      feedback.textContent = text;
      feedback.className = kind === "ok" ? "command-feedback command-feedback--ok" : kind === "bad" ? "command-feedback command-feedback--bad" : "command-feedback";
    }

    const fmtMs = (ms) => {
      const s = Math.round((ms || 0) / 1000);
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      if (h > 0) return h + "h " + m + "m";
      if (m > 0) return m + "m " + (s % 60) + "s";
      return s + "s";
    };

    function renderLiveMetrics(data) {
      const live = data.liveSummary;
      if (live) {
        document.getElementById("live-uptime").textContent = fmtMs(live.uptimeMs);
        document.getElementById("live-dedup").textContent = live.totalRawErrors + " → " + live.uniqueIncidents + " (" + Number(live.dedupPct || 0).toFixed(1) + "%)";
        document.getElementById("live-prs-gate").textContent = live.prsOpened + " PR · " + live.check4Passed + " pass / " + live.check4Failed + " fail";
        document.getElementById("live-siblings").textContent = live.siblingsFixed + " fixed / " + live.siblingsFound + " found";
        document.getElementById("live-spend").textContent = "$" + Number(live.spendUsd || 0).toFixed(4) + " / $" + Number(live.budgetUsd || 3).toFixed(2);
        document.getElementById("live-hashes").textContent = live.ledgerHashCount + " hashed (" + live.ledgerLegacyLines + " legacy)";
        const integrity = document.getElementById("ledger-integrity");
        integrity.textContent = live.ledgerLogOk ? "log chain OK" : "log tamper detected";
        integrity.className = live.ledgerLogOk ? "tag tag--ok" : "tag tag--bad";
      }

      const q = data.qualityMetrics;
      if (q && q.sedena && q.demoShop) {
        const s = q.sedena;
        const d = q.demoShop;
        const hasLive = s.source === "live_sonarcloud" || d.source === "live_sonarcloud";
        const badge = document.getElementById("quality-source-badge");
        badge.textContent = hasLive ? "live sonarcloud + local vitest" : "verified baseline (offline/cached)";
        badge.className = hasLive ? "tag tag--ok" : "tag";
        document.getElementById("q-sedena").textContent =
          "Sonar " + Number(s.sonarCoveragePct).toFixed(1) + "% · Local " + Number(s.localLineCoveragePct).toFixed(2) + "% · Dup " + Number(s.duplicationsPct).toFixed(1) + "% · Hotspots " + Number(s.hotspotsReviewedPct).toFixed(1) + "% · B/V/S " + s.bugs + "/" + s.vulnerabilities + "/" + s.codeSmells;
        document.getElementById("q-demoshop").textContent =
          "Sonar " + Number(d.sonarCoveragePct).toFixed(1) + "% · Open " + d.openIssues + " · Local routes " + Number(d.localRoutesCoveragePct).toFixed(2) + "%";
      }
    }

    function renderStatus(data) {
      renderLiveMetrics(data);
      const items = data.items || [];
      const pending = items.filter((i) => i.state !== "pr_merged" && i.state !== "left_for_human");
      const verifiedPrs = items.filter((i) => i.state === "pr_opened" && i.checks && i.checks.qualityGate === "passed").length;
      const checking = items.filter((i) => i.state === "checking_gate" || (i.prUrl && i.checks && i.checks.qualityGate !== "passed" && i.state !== "pr_merged" && i.state !== "left_for_human")).length;
      document.getElementById("pending-count").textContent = pending.length + " pending · " + verifiedPrs + " gate-verified";
      document.getElementById("btn-recheck").hidden = checking === 0;
      document.getElementById("drawer-spend").textContent = "$" + Number(data.cost.totalUsd || 0).toFixed(4) + " / $" + Number(data.budgetUsd || 3).toFixed(2) + " (" + (data.cost.calls || 0) + " call(s))";

      const list = document.getElementById("drawer-items");
      list.textContent = "";
      if (items.length === 0) {
        list.appendChild(el("div", "label-s", "No ledger items recorded."));
        return;
      }
      for (const item of items) {
        const box = el("div", "drawer-item");
        const top = el("div", "drawer-row");
        top.appendChild(el("span", "mono", item.id + " · " + item.kind + " · x" + item.count));
        const tags = el("div", "tags");
        tags.appendChild(el("span", tagClass(item.state), item.state));
        tags.appendChild(el("span", tagClass(item.checks && item.checks.qualityGate), "Gate: " + ((item.checks && item.checks.qualityGate) || "not checked")));
        top.appendChild(tags);
        box.appendChild(top);
        box.appendChild(el("div", "label-s", item.summary));
        if (item.rejections && item.rejections.length > 0) {
          box.appendChild(el("div", "label-s", "Rejections: " + item.rejections.map((r) => r.step + ": " + r.reasons.join(", ")).join(" | ")));
        }
        const safe = safeHttpUrl(item.prUrl);
        if (safe) {
          const links = el("div", "drawer-links");
          const a = el("a", "", safe);
          a.href = safe;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          links.appendChild(a);
          box.appendChild(links);
        }
        list.appendChild(box);
      }
    }

    async function refreshStatus() {
      try {
        const res = await fetch("/api/status", { cache: "no-store" });
        if (res.ok) renderStatus(await res.json());
      } catch {
        setFeedback("Could not reach /api/status.", "bad");
      }
    }

    async function postAction(endpoint, payload) {
      setFeedback("Executing…", "");
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload || {})
        });
        const data = await res.json();
        if (res.ok && data.ok) {
          setFeedback(data.message || "Done.", "ok");
        } else {
          setFeedback(data.error || data.message || ("Action failed (" + res.status + ")"), "bad");
        }
      } catch {
        setFeedback("Request failed.", "bad");
      }
      await refreshStatus();
    }

    document.getElementById("btn-fix-all").addEventListener("click", () => void postAction("/api/court/fix-all"));
    document.getElementById("btn-approve").addEventListener("click", () => void postAction("/api/court/approve-verified"));
    document.getElementById("btn-recheck").addEventListener("click", () => void postAction("/api/court/approve-verified", { recheckGate: true }));
    document.getElementById("btn-leave").addEventListener("click", () => void postAction("/api/court/leave"));
    orderForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const order = orderInput.value.trim();
      if (!order) return;
      await postAction("/api/court/order", { order });
      orderInput.value = "";
    });

    refreshStatus();
    setInterval(refreshStatus, 5000);
  </script>
</body>
</html>
`;
}

function edictTagClass(status: string): string {
  if (status === "passed" || status === "pr_opened" || status === "pr_merged" || status === "clean") return "edict-tag edict-tag--ok";
  if (status === "failed" || status === "left_for_you") return "edict-tag edict-tag--bad";
  if (status === "checking_gate" || status === "left_for_human") return "edict-tag edict-tag--warn";
  return "edict-tag";
}

function renderDossier(live: CourtItem | undefined, extraLines: readonly string[] = []): string {
  if (!live && extraLines.length === 0) return "";
  const lines: string[] = [...extraLines];
  if (live) {
    lines.push(
      `Quaestor Sonar: ${live.sonarStatus}`,
      `Censor checks: base ${live.checks.failsOnBase} · fix ${live.checks.passesOnFix} · suite ${live.checks.fullSuite} · Sonar gate ${live.checks.qualityGate} · anti-cheat ${live.checks.anticheat}`
    );
    if (live.rejections.length > 0) {
      lines.push(`Rejections: ${live.rejections.map((r) => `${r.step}: ${r.reasons.join(", ")}`).join(" | ")}`);
    }
    lines.push(`Cost: $${live.costUsd.toFixed(4)} · updated ${live.updatedAt}`);
  }
  return `<details class="edict-dossier"><summary>Technical dossier</summary><div class="edict-dossier-body">${lines.map((l) => `<div>${esc(l)}</div>`).join("")}</div></details>`;
}

function renderWhatWentWrongList(facts: ReportFacts, byId: ReadonlyMap<string, CourtItem>): { html: string; count: number } {
  const entries: string[] = [];
  for (const item of facts.notCheckedFixes) {
    const live = byId.get(item.id);
    const pr = item.prUrl ? ` · ${renderExternalLink(item.prUrl)}` : "";
    const dossier = renderDossier(live);
    entries.push(
      `<li><div class="edict-item-top"><strong>${esc(item.id)}</strong><span class="edict-tag edict-tag--warn">not_checked</span><span class="edict-meta">${esc(item.kind)} · ${esc(item.state)}</span></div><div>${esc(item.reasons.join("; "))}${pr}</div>${dossier}</li>`
    );
  }
  for (const r of facts.caughtMyself) {
    entries.push(
      `<li><div class="edict-item-top"><strong>${esc(r.itemId)}</strong><span class="edict-tag edict-tag--bad">rejected</span><span class="edict-meta">${esc(r.step)}</span></div><div>${esc(r.reasons.join("; "))}</div></li>`
    );
  }
  for (const item of facts.leftForYou) {
    if (item.state === "pr_opened" || item.state === "pr_merged") continue;
    const live = byId.get(item.id);
    const notCheckedSet = new Set(facts.notCheckedFixes.find((n) => n.id === item.id)?.reasons ?? []);
    const humanReasons = item.reasons.filter((reason) => !notCheckedSet.has(reason));
    const reasons = humanReasons.length > 0 ? humanReasons : item.reasons;
    const prUrl = live?.prUrl ?? item.prUrl;
    const pr = prUrl ? ` · ${renderExternalLink(prUrl)}` : "";
    const dossier = renderDossier(live);
    entries.push(
      `<li><div class="edict-item-top"><strong>${esc(item.id)}</strong><span class="${edictTagClass(item.state)}">${esc(item.state)}</span><span class="edict-meta">${esc(item.kind)}</span></div><div>${esc(reasons.join("; "))}${pr}</div>${dossier}</li>`
    );
  }
  for (const r of facts.restarts) {
    entries.push(
      `<li><div class="edict-item-top"><strong>Restart</strong><span class="edict-tag edict-tag--warn">pid ${r.stoppedPid} → ${r.resumedPid}</span><span class="edict-meta">${r.resumedItems.length} resumed</span></div><div>Stopped at ${esc(r.stoppedAt)}, resumed at ${esc(r.resumedAt)}</div></li>`
    );
  }
  if (entries.length === 0) return { html: "<li>Nothing went wrong.</li>", count: 0 };
  return { html: entries.join(""), count: entries.length };
}

function renderPutOutList(facts: ReportFacts, byId: ReadonlyMap<string, CourtItem>): string {
  if (facts.firesPutOut.length === 0) return "<li>None.</li>";
  return facts.firesPutOut
    .map((f) => {
      const pr = f.prUrl ? ` · ${renderExternalLink(f.prUrl)}` : "";
      const notice = f.sonarNotice ? [f.sonarNotice] : [];
      const dossier = renderDossier(byId.get(f.id), [...notice, `Censor proof: ${f.proofLine}`]);
      return `<li><div class="edict-item-top"><strong>${esc(f.id)}</strong><span class="edict-tag edict-tag--ok">pr_opened</span><span class="edict-meta">${f.errorCount} error(s)</span></div><div>${esc(f.what)}${pr}</div>${dossier}</li>`;
    })
    .join("");
}

function renderPreventedList(facts: ReportFacts, byId: ReadonlyMap<string, CourtItem>): string {
  if (facts.firesPrevented.fixed.length === 0) {
    return `<li>${facts.firesPrevented.found === 0 ? "None." : `0 fixed out of ${facts.firesPrevented.found} sibling issue(s) queued.`}</li>`;
  }
  return facts.firesPrevented.fixed
    .map((s) => {
      const pr = s.prUrl ? ` · ${renderExternalLink(s.prUrl)}` : "";
      const rule = s.ruleKey ? `, ${esc(s.ruleKey)}` : "";
      const dossier = renderDossier(byId.get(s.id), [`Censor proof: ${s.proofLine}`]);
      return `<li><div class="edict-item-top"><strong>${esc(s.id)}</strong><span class="edict-tag edict-tag--ok">pr_opened</span></div><div>${esc(s.file)}${rule}${pr}</div>${dossier}</li>`;
    })
    .join("");
}

function renderLeftList(facts: ReportFacts, byId: ReadonlyMap<string, CourtItem>): string {
  if (facts.leftForYou.length === 0) return "<li>None.</li>";
  return facts.leftForYou
    .map((item) => {
      const live = byId.get(item.id);
      const count = live ? ` · ${live.count} error(s)` : "";
      const summary = live ? ` — ${esc(live.summary)}` : "";
      const prUrl = live?.prUrl ?? item.prUrl;
      const pr = prUrl ? ` · ${renderExternalLink(prUrl)}` : "";
      const dossier = renderDossier(live);
      return `<li><div class="edict-item-top"><strong>${esc(item.id)}</strong><span class="${edictTagClass(item.state)}">${esc(item.state)}</span><span class="edict-meta">${esc(item.kind)}${esc(count)}</span></div><div>${esc(item.reasons.join("; "))}${summary}${pr}</div>${dossier}</li>`;
    })
    .join("");
}

function renderCaughtList(facts: ReportFacts): string {
  if (facts.caughtMyself.length === 0) return "<li>No fixes rejected.</li>";
  return facts.caughtMyself.map((r) => `<li><strong>${esc(r.itemId)}</strong> (${esc(r.step)}): ${esc(r.reasons.join("; "))}</li>`).join("");
}

function renderRestartList(facts: ReportFacts): string {
  if (facts.restarts.length === 0) return "<li>None (single uninterrupted run).</li>";
  return facts.restarts
    .map((r) => {
      const notRep =
        r.notRepeated.length > 0
          ? `<details class="edict-dossier"><summary>Not repeated (${r.notRepeated.length} step(s))</summary><div class="edict-dossier-body">${r.notRepeated.map((s) => `<div>${esc(s)}</div>`).join("")}</div></details>`
          : "";
      return `<li>Stopped pid ${r.stoppedPid} at ${esc(r.stoppedAt)}, resumed pid ${r.resumedPid} at ${esc(r.resumedAt)} (${r.resumedItems.length} resumed, ${r.notRepeated.length} not repeated)${notRep}</li>`;
    })
    .join("");
}

function renderApprovalLinks(facts: ReportFacts, items: readonly CourtItem[]): string {
  const seen = new Set<string>();
  const prs: Array<{ id: string; url: string; state: string }> = [];
  for (const pr of facts.needsYou.prsToApprove) {
    seen.add(pr.id);
    prs.push({ id: pr.id, url: pr.url, state: "pr_opened" });
  }
  for (const item of items) {
    if (item.prUrl && item.state !== "pr_merged" && !seen.has(item.id)) {
      seen.add(item.id);
      prs.push({ id: item.id, url: item.prUrl, state: item.state });
    }
  }
  if (prs.length === 0) return "<li>No pull requests waiting for approval.</li>";
  return prs
    .map((p) => `<li><div class="edict-item-top"><strong>${esc(p.id)}</strong><span class="${edictTagClass(p.state)}">${esc(p.state)}</span></div><div>${renderExternalLink(p.url)}</div></li>`)
    .join("");
}

export interface HeraldScriptInput {
  readonly date: string;
  readonly notCheckedCount: number;
  readonly leftForHumanCount: number;
  readonly rejectedCount: number;
  readonly restartsCount: number;
  readonly firesPutOutCount: number;
  readonly preventedFixedCount: number;
  readonly preventedFoundCount: number;
  readonly totalRawErrors: number;
  readonly uniqueIncidents: number;
  readonly spendUsd: number;
  readonly budgetUsd: number;
  readonly prsToApproveCount: number;
}

const countUnit = (n: number, singular: string, plural = `${singular}s`) => `${n} ${n === 1 ? singular : plural}`;

export function buildHeraldScript(input: HeraldScriptInput): string {
  const trouble: string[] = [];
  if (input.notCheckedCount > 0) {
    trouble.push(`${countUnit(input.notCheckedCount, "fix", "fixes")} ${input.notCheckedCount === 1 ? "has an unverified check" : "have unverified checks"}`);
  }
  if (input.leftForHumanCount > 0) {
    trouble.push(`${countUnit(input.leftForHumanCount, "item")} ${input.leftForHumanCount === 1 ? "was" : "were"} left for mortal hands`);
  }
  if (input.rejectedCount > 0) {
    trouble.push(`Censor rejected ${countUnit(input.rejectedCount, "bad patch", "bad patches")}`);
  }
  if (input.restartsCount > 0) {
    trouble.push(`the watch restarted ${countUnit(input.restartsCount, "time")}`);
  }

  const opening = `Citizens, the night watch reports for ${input.date}.`;
  const troubleLine =
    trouble.length > 0
      ? `First, the trouble: ${trouble.join("; ")}.`
      : "First, the bad news: there is none. Every check passed and nobody dropped a torch.";

  const firesText = input.firesPutOutCount === 0 ? "We put out zero fires" : `We put out ${countUnit(input.firesPutOutCount, "fire")}`;
  const sweepText =
    input.preventedFoundCount === 0
      ? "found no sibling bugs"
      : `prevented ${input.preventedFixedCount} of ${countUnit(input.preventedFoundCount, "sibling bug")}`;
  const dedupText =
    input.totalRawErrors > 0
      ? `, turning ${countUnit(input.totalRawErrors, "crash", "crashes")} into ${countUnit(input.uniqueIncidents, "incident")}`
      : "";
  const workLine = `${firesText} and ${sweepText}${dedupText}.`;

  const spendStr = input.spendUsd > 0 && input.spendUsd < 0.01 ? input.spendUsd.toFixed(4) : input.spendUsd.toFixed(2);
  const spendLine = `Total spend: $${spendStr} of $${input.budgetUsd.toFixed(2)}.`;

  let closingLine: string;
  if (input.prsToApproveCount === 0 && trouble.length === 0) {
    closingLine = "Nothing waits in the courtroom. Go back to sleep. Vale.";
  } else if (input.prsToApproveCount === 0) {
    closingLine = "The dossier awaits your judgment. Vale.";
  } else if (input.prsToApproveCount === 1) {
    closingLine = "1 pull request awaits your seal in the courtroom. Vale.";
  } else {
    closingLine = `${input.prsToApproveCount} pull requests await your seal in the courtroom. Vale.`;
  }

  return `${opening} ${troubleLine} ${workLine} ${spendLine} ${closingLine}`;
}

export async function renderEdictHtml(runsDir: string, options: { readonly date?: string; readonly budgetUsd?: number } = {}): Promise<string> {
  const date = await resolveReportDate(runsDir, options.date);
  const budgetUsd = options.budgetUsd ?? 3;
  const [facts, status, rawLead] = await Promise.all([
    collectReportFacts(runsDir, { date, budgetUsd }),
    collectCourtStatus(runsDir, budgetUsd),
    readExistingLead(runsDir, date)
  ]);
  const lead = reconcileLeadSpend(rawLead, facts.cost);
  const byId = new Map(status.items.map((item) => [item.id, item]));

  const incidents = status.items.filter((i) => i.kind === "incident");
  const totalRawErrors = incidents.reduce((sum, i) => sum + i.count, 0);
  const repeatsDropped = Math.max(0, totalRawErrors - incidents.length);
  const gatePassed = status.items.filter((i) => i.checks.qualityGate === "passed").length;
  const gateFailed = status.items.filter((i) => i.checks.qualityGate === "failed").length;
  const gateNotChecked = status.items.length - gatePassed - gateFailed;
  const shiftWindow = facts.shiftWindow;
  const whatWentWrong = renderWhatWentWrongList(facts, byId);
  const leftForHumanCount = facts.leftForYou.filter((item) => item.state !== "pr_opened" && item.state !== "pr_merged").length;
  const heraldScript = buildHeraldScript({
    date: facts.date,
    notCheckedCount: facts.notCheckedFixes.length,
    leftForHumanCount,
    rejectedCount: facts.caughtMyself.length,
    restartsCount: facts.restarts.length,
    firesPutOutCount: facts.firesPutOut.length,
    preventedFixedCount: facts.firesPrevented.fixed.length,
    preventedFoundCount: facts.firesPrevented.found,
    totalRawErrors,
    uniqueIncidents: incidents.length,
    spendUsd: facts.cost.totalUsd,
    budgetUsd: facts.budgetUsd,
    prsToApproveCount: facts.needsYou.prsToApprove.length
  });

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ACTA DIURNA · ${esc(facts.date)}</title>
  <link rel="icon" type="image/png" href="/sedena-mark.png" />
  <link rel="stylesheet" href="/court.css" />
  <script>
    try {
      const savedTheme = localStorage.getItem("sedena-theme");
      if (savedTheme === "light" || savedTheme === "dark") {
        document.documentElement.setAttribute("data-theme", savedTheme);
      }
    } catch {
      // Storage blocked: stay on dark theme.
    }
  </script>
</head>
<body>
  <div class="rails" aria-hidden="true"></div>
  ${renderNavbar("report", true)}

  <main class="court-wrap">
    <div class="court-stage">
      <div class="stage-head">
        <div class="stage-head-meta">
          ${renderLabel("06", "SCRIBA · ACTA DIURNA")}
          <span class="label-s">Morning report · ${esc(facts.date)} · ${esc(shiftWindow)}</span>
        </div>
        <a class="btn btn--primary-dark" href="/court">${renderRollingLabel("Enter Courtroom")}${renderButtonArrow()}</a>
      </div>

      <article class="edict" id="edict">
        <div class="scroll-roller" aria-hidden="true"></div>
        <div class="edict-inner">
          <div class="edict-bar">
            <div class="edict-bar-meta">
              <span class="label-s">[ ACTA DIURNA · ${esc(facts.date)} ]</span>
              <span class="label-s" id="herald-status">Praeco ready · Web Speech API</span>
            </div>
            <div class="edict-controls">
              <button type="button" class="btn btn--parchment" id="hear-btn">${renderRollingLabel("Hear the herald")}${renderButtonArrow()}</button>
              <button type="button" class="btn btn--parchment-outline" id="stop-btn"><span class="btn-box btn-main"><span class="btn-text">Stop</span></span></button>
            </div>
          </div>

          <div id="edict-body">
            <div class="edict-head">
              <h1>ACTA DIURNA · ${esc(facts.date)}</h1>
              <p class="edict-greet">Ave. The watch reports:</p>
              ${lead ? `<div class="edict-lead"><span class="label-s">[ SCRIBA · SUMMARY ]</span><p>${esc(lead)}</p></div>` : ""}
            </div>

            <div class="edict-grid" aria-label="Edict summary">
              <div>
                <div class="label-s">01 / Shift window</div>
                <div class="edict-stat-val">${esc(shiftWindow)}</div>
                <div class="edict-stat-sub">uptime ${fmtDuration(facts.uptimeMs)} (${facts.heartbeats} beat(s))</div>
              </div>
              <div>
                <div class="label-s">02 / Spend vs budget</div>
                <div class="edict-stat-val">$${facts.cost.totalUsd.toFixed(4)}</div>
                <div class="edict-stat-sub">of $${facts.budgetUsd.toFixed(2)} (${facts.cost.calls} call(s))</div>
              </div>
              <div>
                <div class="label-s">03 / Repeat dedup</div>
                <div class="edict-stat-val">${repeatsDropped} dropped</div>
                <div class="edict-stat-sub">${totalRawErrors} raw → ${incidents.length} unique</div>
              </div>
              <div>
                <div class="label-s">04 / Gate &amp; checks</div>
                <div class="edict-stat-val">${gatePassed} passed</div>
                <div class="edict-stat-sub">${gateFailed} failed · ${gateNotChecked} not_checked</div>
              </div>
            </div>

            <div class="edict-offices" aria-label="Night watch offices">
              <div class="edict-office-cell"><span class="edict-office-roman">Vigil</span><span class="edict-office-role">Watcher</span></div>
              <div class="edict-office-cell"><span class="edict-office-roman">Quaestor</span><span class="edict-office-role">Investigator</span></div>
              <div class="edict-office-cell"><span class="edict-office-roman">Faber</span><span class="edict-office-role">Fixer</span></div>
              <div class="edict-office-cell"><span class="edict-office-roman">Censor</span><span class="edict-office-role">Verifier</span></div>
              <div class="edict-office-cell"><span class="edict-office-roman">Aedile</span><span class="edict-office-role">Sweeper</span></div>
              <div class="edict-office-cell"><span class="edict-office-roman">Scriba</span><span class="edict-office-role">Reporter</span></div>
            </div>

            <section class="edict-section">
              <div class="edict-section-head">
                <div class="edict-section-title"><span class="edict-numeral">I.</span><h2>What went wrong (${whatWentWrong.count})</h2></div>
                <span class="edict-office">Censor · Omega checkpoints</span>
              </div>
              <ul class="edict-list">${whatWentWrong.html}</ul>
            </section>

            <section class="edict-section">
              <div class="edict-section-head">
                <div class="edict-section-title"><span class="edict-numeral">II.</span><h2>Fires put out (${facts.firesPutOut.length})</h2></div>
                <span class="edict-office">Vigil · Quaestor · Faber · Censor</span>
              </div>
              <ul class="edict-list">${renderPutOutList(facts, byId)}</ul>
            </section>

            <section class="edict-section">
              <div class="edict-section-head">
                <div class="edict-section-title"><span class="edict-numeral">III.</span><h2>Fires prevented (${facts.firesPrevented.fixed.length} of ${facts.firesPrevented.found} found)</h2></div>
                <span class="edict-office">Aedile</span>
              </div>
              <ul class="edict-list">${renderPreventedList(facts, byId)}</ul>
            </section>

            <section class="edict-section">
              <div class="edict-section-head">
                <div class="edict-section-title"><span class="edict-numeral">IV.</span><h2>Left for you (${facts.leftForYou.length})</h2></div>
                <span class="edict-office">Quaestor · Faber · Censor</span>
              </div>
              <ul class="edict-list">${renderLeftList(facts, byId)}</ul>
            </section>

            <section class="edict-section">
              <div class="edict-section-head">
                <div class="edict-section-title"><span class="edict-numeral">V.</span><h2>Caught myself (${facts.caughtMyself.length})</h2></div>
                <span class="edict-office">Censor anti-cheat</span>
              </div>
              <ul class="edict-list">${renderCaughtList(facts)}</ul>
            </section>

            <section class="edict-section">
              <div class="edict-section-head">
                <div class="edict-section-title"><span class="edict-numeral">VI.</span><h2>Restarts (${facts.restarts.length})</h2></div>
                <span class="edict-office">Omega checkpoints</span>
              </div>
              <ul class="edict-list">${renderRestartList(facts)}</ul>
            </section>

            <section class="edict-section">
              <div class="edict-section-head">
                <div class="edict-section-title"><span class="edict-numeral">VII.</span><h2>Cost</h2></div>
                <span class="edict-office">Scriba</span>
              </div>
              <ul class="edict-list">
                <li>Total spend: $${facts.cost.totalUsd.toFixed(4)} / $${facts.budgetUsd.toFixed(2)} budget (${facts.cost.calls} model call(s): Quaestor $${facts.cost.byWho.investigator.toFixed(4)}, Faber $${facts.cost.byWho.fixer.toFixed(4)}, Scriba $${facts.cost.byWho.reporter.toFixed(4)})</li>
                <li>Uptime: ${fmtDuration(facts.uptimeMs)} (active ${fmtDuration(facts.activeMs)}, idle ${fmtDuration(facts.idleMs)}, ${facts.heartbeats} heartbeat(s))</li>
              </ul>
            </section>

            <div class="edict-close">
              <div class="edict-close-head">
                <p class="edict-vale">The watch ends. Vale.</p>
                <a class="btn btn--parchment" href="/court">${renderRollingLabel("Enter Courtroom")}${renderButtonArrow()}</a>
              </div>
              <ul class="edict-list">${renderApprovalLinks(facts, status.items)}</ul>
            </div>
          </div>
        </div>
        <div class="scroll-roller scroll-roller--bottom" aria-hidden="true"></div>
      </article>
    </div>
  </main>

  ${renderFooter()}

  <script>
    const themeToggle = document.getElementById("theme-toggle");
    if (themeToggle) {
      const syncTheme = () => {
        const isDark = document.documentElement.getAttribute("data-theme") === "dark";
        themeToggle.setAttribute("aria-pressed", String(isDark));
      };
      syncTheme();
      themeToggle.addEventListener("click", () => {
        const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", next);
        syncTheme();
        try {
          localStorage.setItem("sedena-theme", next);
        } catch {
          // Ignore storage restrictions.
        }
      });
    }

    const hearBtn = document.getElementById("hear-btn");
    const stopBtn = document.getElementById("stop-btn");
    const heraldStatus = document.getElementById("herald-status");
    const HERALD_SCRIPT = ${JSON.stringify(heraldScript).replaceAll("<", "\\u003c")};

    hearBtn.addEventListener("click", () => {
      if (!("speechSynthesis" in globalThis)) {
        heraldStatus.textContent = "Speech synthesis unavailable in this browser";
        return;
      }
      globalThis.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(HERALD_SCRIPT);
      utterance.onend = () => { heraldStatus.textContent = "Praeco finished"; };
      utterance.onerror = () => { heraldStatus.textContent = "Praeco stopped"; };
      heraldStatus.textContent = "Praeco reading aloud…";
      globalThis.speechSynthesis.speak(utterance);
    });

    stopBtn.addEventListener("click", () => {
      if ("speechSynthesis" in globalThis) globalThis.speechSynthesis.cancel();
      heraldStatus.textContent = "Praeco stopped";
    });
  </script>
</body>
</html>
`;
}
