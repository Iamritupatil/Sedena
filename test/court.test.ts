import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { get as httpGet, request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordCost } from "../src/cost/meter.ts";
import { createIngestServer, type CourtOptions } from "../src/ingest/server.ts";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";
import { buildHeraldScript, collectCourtStatus, collectQualityMetrics, prUrlOf, renderEdictHtml, resolveReportDate } from "../src/report/court.ts";
import { isLocalhostRequest, isLoopbackAddress } from "../src/report/court-actions.ts";
import type { Fetch, SonarClient } from "../src/tools/sonar.ts";
import type { ErrorReport } from "../src/watcher/watcher.ts";

const servers: Array<{ close: () => void }> = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

const tmpRuns = () => join(mkdtempSync(join(tmpdir(), "sedena-court-")), "runs");

async function startCourtServer(
  runsDir: string,
  handle: (r: ErrorReport) => Promise<unknown> = async () => undefined,
  budgetUsd = 3,
  extra: Omit<CourtOptions, "runsDir" | "budgetUsd"> = {}
) {
  const server = createIngestServer(handle, () => {}, { runsDir, budgetUsd, ...extra });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function rawGetStatus(baseUrl: string, rawPath: string): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const url = new URL(baseUrl);
    const req = httpGet({ hostname: url.hostname, port: Number(url.port), path: rawPath }, (res) => {
      res.resume();
      res.on("end", () => resolvePromise(res.statusCode ?? 0));
    });
    req.on("error", rejectPromise);
  });
}

function rawPostStatus(baseUrl: string, path: string, headers: Record<string, string>, body = "{}"): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const url = new URL(baseUrl);
    const req = httpRequest(
      {
        hostname: url.hostname,
        port: Number(url.port),
        path,
        method: "POST",
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), ...headers }
      },
      (res) => {
        res.resume();
        res.on("end", () => resolvePromise(res.statusCode ?? 0));
      }
    );
    req.on("error", rejectPromise);
    req.end(body);
  });
}

describe("court dashboard and Roman edict report", () => {
  it("serves GET /, GET /api/status, GET /report, and GET /court.css from existing ledger, run, and report files without breaking POST /ingest", async () => {
    const runsDir = tmpRuns();
    const ledger = new Ledger(runsDir, () => new Date("2026-12-21T06:55:00Z"));
    const log = new RunLog(runsDir, () => new Date("2026-12-21T06:55:00Z"));

    await ledger.create({
      id: "inc-1",
      kind: "incident",
      state: "pr_opened",
      count: 3,
      stepsDone: ["investigate", "fix_1", "verify_1", "pr_1", "gate_1"],
      prUrl: "https://github.com/o/shop/pull/10",
      error: { type: "TypeError", message: "bad <input>", stack: "s", url: "/cart/total", service: "shop-api" },
      evidence: {
        investigate: {
          diagnosis: { cause: "length < 0", files: ["src/routes/cart.ts"], lines: [] },
          sonar: { status: "found", issueKey: "AX1", ruleKey: "typescript:S3981", file: "src/routes/cart.ts", message: "m", createdDaysAgo: 5 }
        },
        fix_1: {},
        verify_1: {
          failsOnBase: { status: "passed", output: "" },
          passesOnFix: { status: "passed", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: []
        },
        pr_1: { number: 10 },
        gate_1: { qualityGate: { status: "not_checked", output: "timed out" } }
      }
    });
    await ledger.create({
      id: "inc-1-sweep-1",
      kind: "sweep",
      state: "checking_gate",
      parentId: "inc-1",
      issueKey: "AX2",
      stepsDone: ["fix_1", "verify_1", "pr_1"],
      rejections: [{ step: "verify_1", reasons: ["anti-cheat (empty_catch): empty catch"], at: "2026-12-21T03:00:00Z" }],
      evidence: {
        investigate: {
          diagnosis: { cause: "sibling", files: ["src/routes/checkout.ts"], lines: [] },
          sonar: { status: "not_checked", reason: "SonarQube has no open issue on src/routes/checkout.ts" }
        },
        fix_1: {},
        verify_1: {
          failsOnBase: { status: "not_checked", output: "no crash" },
          passesOnFix: { status: "not_checked", output: "no crash" },
          fullSuite: { status: "failed", output: "1 failed" },
          anticheat: []
        },
        pr_1: { number: 11, url: "https://github.com/o/shop/pull/11" }
      }
    });
    await ledger.create({
      id: "inc-2",
      kind: "incident",
      state: "left_for_you",
      count: 2,
      stepsDone: ["investigate", "fix_1", "verify_1"],
      evidence: {
        conclude: { outcome: "left_for_you", because: ["check 3 failed: full suite fails"] }
      }
    });

    await log.append({ event: "sedena.started", pid: 10 });
    await log.append({ event: "heartbeat", pid: 10 });
    await log.append({ event: "step.started", id: "inc-1-sweep-1", step: "fix_1", pid: 10 });
    await log.append({ event: "step.finished", id: "inc-1-sweep-1", step: "fix_1", pid: 10, skipped: null });
    await log.append({ event: "sedena.started", pid: 20 });
    await log.append({ event: "heartbeat", pid: 20 });
    await recordCost(runsDir, { who: "investigator", itemId: "inc-1", costUsd: 0.12 });
    await recordCost(runsDir, { who: "fixer", itemId: "inc-1-sweep-1", costUsd: 0.35 });

    writeFileSync(
      join(runsDir, "report-2026-12-21.md"),
      "# Sedena Night Report — 2026-12-21\n\nQuiet watch with one fire put out.\n\n## 🔥 Fires put out (1)\n- **inc-1**\n"
    );

    const ingested: ErrorReport[] = [];
    const base = await startCourtServer(runsDir, async (r) => void ingested.push(r), 5);

    const statusRes = await fetch(`${base}/api/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      heartbeats: number;
      budgetUsd: number;
      cost: { totalUsd: number };
      restarts: unknown[];
      items: Array<{ id: string; currentStep: string; checks: Record<string, string> }>;
      sweepQueue: Array<{ id: string; file: string }>;
      liveSummary: {
        totalRawErrors: number;
        uniqueIncidents: number;
        dedupPct: number;
        prsOpened: number;
        check4Passed: number;
        check4Failed: number;
        check4NotChecked: number;
        siblingsFound: number;
        siblingsFixed: number;
        spendUsd: number;
        budgetUsd: number;
        ledgerHashCount: number;
        ledgerLogOk: boolean;
      };
      qualityMetrics: {
        sedena: { projectKey: string; sonarCoveragePct: number; localLineCoveragePct: number; duplicationsPct: number; hotspotsReviewedPct: number; bugs: number; vulnerabilities: number; codeSmells: number };
        demoShop: { projectKey: string; sonarCoveragePct: number; openIssues: number; localRoutesCoveragePct: number };
      };
    };
    expect(statusJson.heartbeats).toBe(2);
    expect(statusJson.budgetUsd).toBe(5);
    expect(statusJson.cost.totalUsd).toBeCloseTo(0.47, 5);
    expect(statusJson.restarts).toHaveLength(1);
    expect(statusJson.liveSummary).toMatchObject({
      totalRawErrors: 5,
      uniqueIncidents: 2,
      dedupPct: 60,
      prsOpened: 2,
      check4Passed: 0,
      check4Failed: 0,
      check4NotChecked: 3,
      siblingsFound: 1,
      siblingsFixed: 0,
      budgetUsd: 5,
      ledgerHashCount: 6,
      ledgerLogOk: true
    });
    expect(statusJson.liveSummary.spendUsd).toBeCloseTo(0.47, 5);
    expect(statusJson.qualityMetrics.sedena).toMatchObject({
      projectKey: "Iamritupatil_Sedena",
      sonarCoveragePct: 80.5,
      localLineCoveragePct: 85.75,
      duplicationsPct: 0.0,
      hotspotsReviewedPct: 100.0,
      bugs: 2,
      vulnerabilities: 27,
      codeSmells: 10
    });
    expect(statusJson.qualityMetrics.demoShop).toMatchObject({
      projectKey: "iamritupatil_Sedena-demo-shop",
      sonarCoveragePct: 47.6,
      openIssues: 16,
      localRoutesCoveragePct: 75.78
    });
    expect(statusJson.items.find((i) => i.id === "inc-1")).toMatchObject({
      id: "inc-1",
      checks: { failsOnBase: "passed", passesOnFix: "passed", fullSuite: "passed", qualityGate: "not checked", anticheat: "clean" }
    });
    expect(statusJson.items.find((i) => i.id === "inc-1-sweep-1")).toMatchObject({
      id: "inc-1-sweep-1",
      currentStep: "gate",
      prUrl: "https://github.com/o/shop/pull/11",
      checks: { failsOnBase: "not checked", passesOnFix: "not checked", fullSuite: "failed", qualityGate: "not checked" }
    });
    expect(statusJson.sweepQueue).toEqual([
      expect.objectContaining({ id: "inc-1-sweep-1", file: "src/routes/checkout.ts", prUrl: "https://github.com/o/shop/pull/11" })
    ]);

    // GET / and GET /report both serve the dignified morning report directly without a wax-seal blocker.
    for (const path of ["/", "/report"]) {
      const reportRes = await fetch(`${base}${path}`);
      expect(reportRes.status).toBe(200);
      const reportHtml = await reportRes.text();
      expect(reportHtml).not.toContain("Break the seal");
      expect(reportHtml).not.toContain("sealed-scroll");
      expect(reportHtml).toContain("ACTA DIURNA · 2026-12-21");
      expect(reportHtml).toContain("Ave. The watch reports:");
      expect(reportHtml).toContain("Quiet watch with one fire put out.");
      expect(reportHtml).toContain("bad &lt;input&gt;");
      expect(reportHtml).toContain("Enter Courtroom");
      expect(reportHtml).toContain('href="/court"');
      expect(reportHtml).toContain(">Report</a>");
      expect(reportHtml).toContain(">Courtroom</a>");
      expect(reportHtml).toContain("Shift window");
      expect(reportHtml).toContain("Repeat dedup");
      expect(reportHtml).toContain("3 dropped");
      expect(reportHtml).toContain("5 raw → 2 unique");
      expect(reportHtml).toContain("<details class=\"edict-dossier\">");
      expect(reportHtml).toContain("What went wrong (6)");
      expect(reportHtml.indexOf("What went wrong")).toBeLessThan(reportHtml.indexOf("Fires put out"));
      expect(reportHtml).toContain("SonarQube PR gate not checked (timed out)");
      expect(reportHtml).toContain("Fires put out (1)");
      expect(reportHtml).toContain("Fires prevented (0 of 1 found)");
      expect(reportHtml).toContain("Left for you (3)");
      expect(reportHtml).toContain("checking_gate");
      expect(reportHtml).toContain("left_for_you");
      expect(reportHtml).toContain("not_checked");
      expect(reportHtml).toContain("Caught myself (1)");
      expect(reportHtml).toContain("Restarts (1)");
      expect(reportHtml).toContain("SonarQube PR gate: not checked");
      expect(reportHtml).toContain("$0.4700");
      expect(reportHtml).toContain("of $5.00");
      expect(reportHtml).toContain("Hear the herald");
      expect(reportHtml).toContain("HERALD_SCRIPT");
      expect(reportHtml).not.toContain('document.getElementById("edict-body").innerText');
      expect(reportHtml).toContain("speechSynthesis");
      expect(reportHtml).toContain("The watch ends. Vale.");
      expect(reportHtml).toContain("https://github.com/o/shop/pull/10");
      expect(reportHtml).toContain("https://github.com/o/shop/pull/11");
      expect(reportHtml).toContain("brand-mark");
      expect(reportHtml).toContain("/sedena-mark.png");
      expect(reportHtml).not.toContain("M2 22V10");
      for (const office of ["Vigil", "Quaestor", "Faber", "Censor", "Aedile", "Scriba"]) {
        expect(reportHtml).toContain(office);
      }
    }

    // GET /court serves the full-viewport emperor video courtroom with a slim command bar.
    const courtRes = await fetch(`${base}/court`);
    expect(courtRes.status).toBe(200);
    const courtHtml = await courtRes.text();
    expect(courtHtml).toContain("/court-assets/emperor-throne.mp4");
    expect(courtHtml).toContain("autoplay muted loop playsinline");
    expect(courtHtml).toContain("throne-scrim");
    expect(courtHtml).toContain("metrics-glass");
    expect(courtHtml).toContain("LIVE RUN · runs/");
    expect(courtHtml).toContain("REPO QUALITY");
    expect(courtHtml).toContain("Iamritupatil_Sedena");
    expect(courtHtml).toContain("iamritupatil_Sedena-demo-shop");
    expect(courtHtml).toContain("80.5%");
    expect(courtHtml).toContain("85.75%");
    expect(courtHtml).toContain("47.6%");
    expect(courtHtml).toContain("75.78%");
    expect(courtHtml).toContain("renderLiveMetrics");
    expect(courtHtml).toContain("command-bar");
    expect(courtHtml).toContain("court-drawer");
    expect(courtHtml).toContain("Details");
    expect(courtHtml).toContain("Fix all");
    expect(courtHtml).toContain("Approve verified");
    expect(courtHtml).toContain("Re-check gates");
    expect(courtHtml).toContain("Leave");
    expect(courtHtml).toContain("Other");
    expect(courtHtml).toContain("/api/court/fix-all");
    expect(courtHtml).toContain("/api/court/approve-verified");
    expect(courtHtml).toContain("/api/court/leave");
    expect(courtHtml).toContain("/api/court/order");
    expect(courtHtml).toContain("brand-mark");
    expect(courtHtml).toContain("/sedena-mark.png");
    expect(courtHtml).toContain(">Report</a>");
    expect(courtHtml).toContain(">Courtroom</a>");
    expect(courtHtml).not.toContain("office-grid");

    const cssRes = await fetch(`${base}/court.css`);
    expect(cssRes.status).toBe(200);
    const css = await cssRes.text();
    expect(css).toContain("--font-serif");
    expect(css).toContain("--font-sans");
    expect(css).toContain("--font-mono");
    expect(css).toContain("rgb(224, 224, 224)");
    expect(css).toContain("rgb(18, 19, 22)");
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toContain(".scroll-roller");
    expect(css).toContain(".throne-video");
    expect(css).toContain("object-position: 28% center");
    expect(css).toContain(".metrics-glass");
    expect(css).toContain("backdrop-filter: blur(14px)");
    expect(css).toContain(".throne-scrim");
    expect(css).toContain('url("/sedena-mark.png")');

    const markRes = await fetch(`${base}/sedena-mark.png`);
    expect(markRes.status).toBe(200);
    expect(markRes.headers.get("content-type")).toBe("image/png");
    expect(markRes.headers.get("accept-ranges")).toBe("bytes");
    const markBytes = Buffer.from(await markRes.arrayBuffer());
    expect(markBytes.equals(readFileSync(resolve("web/public/sedena-mark.png")))).toBe(true);

    // Reconciles an existing report lead that recorded pre-reporter spend so it matches Total spend.
    await recordCost(runsDir, { who: "reporter", costUsd: 0.01 });
    writeFileSync(
      join(runsDir, "report-2026-12-21.md"),
      "# Sedena Night Report — 2026-12-21\n\nQuiet watch, and the spend was $0.4700.\n\n## 🔥 Fires put out (1)\n- **inc-1**\n"
    );
    const reconciledHtml = await (await fetch(`${base}/`)).text();
    expect(reconciledHtml).toContain("and the spend was $0.4800.");
    expect(reconciledHtml).not.toContain("and the spend was $0.4700.");
    expect(reconciledHtml).toContain("$0.4800");

    // Without active runner/clients, courtroom POST endpoints answer honestly instead of faking success.
    const noRunnerFix = await fetch(`${base}/api/court/fix-all`, { method: "POST" });
    expect(noRunnerFix.status).toBe(503);
    expect(await noRunnerFix.json()).toMatchObject({ ok: false, error: expect.stringContaining("No active runner") });

    const noGithubApprove = await fetch(`${base}/api/court/approve-verified`, { method: "POST" });
    expect(noGithubApprove.status).toBe(503);
    expect(await noGithubApprove.json()).toMatchObject({ ok: false, error: expect.stringContaining("GitHub client is not configured") });

    const noSonarRecheck = await fetch(`${base}/api/court/approve-verified`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recheckGate: true })
    });
    expect(noSonarRecheck.status).toBe(503);
    expect(await noSonarRecheck.json()).toMatchObject({ ok: false, error: expect.stringContaining("SonarQube client is not configured") });

    const noRunnerOrder = await fetch(`${base}/api/court/order`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ order: "Pause sweeps tonight" })
    });
    expect(noRunnerOrder.status).toBe(200);
    expect(await noRunnerOrder.json()).toMatchObject({ ok: true, saved: true, runnerActive: false });
    expect(readFileSync(join(runsDir, "court-orders.jsonl"), "utf8")).toContain("Pause sweeps tonight");

    // POST /ingest continues to work alongside the court UI routes.
    const report: ErrorReport = { service: "shop-api", level: "error", message: "boom", stack: "Error: boom", url: "/x", count: 1 };
    const ingestRes = await fetch(`${base}/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(report)
    });
    expect(ingestRes.status).toBe(202);
    expect(ingested).toEqual([report]);
    expect((await fetch(`${base}/ingest`)).status).toBe(405);
    expect((await fetch(`${base}/missing`)).status).toBe(404);
  });

  it("serves /court-assets/ with Content-Type and HTTP Range (206) support, rejects traversal, and falls back cleanly when missing", async () => {
    const runsDir = tmpRuns();
    const videoAssets = mkdtempSync(join(tmpdir(), "sedena-video-assets-"));
    const videoFile = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ");
    writeFileSync(join(videoAssets, "emperor-throne.mp4"), videoFile);
    const base = await startCourtServer(runsDir, async () => undefined, 3, { courtAssetsDir: videoAssets });

    // Full asset fetch for emperor-throne.mp4
    const fullRes = await fetch(`${base}/court-assets/emperor-throne.mp4`);
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("content-type")).toBe("video/mp4");
    expect(fullRes.headers.get("accept-ranges")).toBe("bytes");
    expect(fullRes.headers.get("content-length")).toBe(String(videoFile.length));
    expect(Buffer.from(await fullRes.arrayBuffer()).subarray(0, 16).equals(videoFile.subarray(0, 16))).toBe(true);

    // Bounded HTTP Range request (206 Partial Content)
    const rangeRes = await fetch(`${base}/court-assets/emperor-throne.mp4`, {
      headers: { range: "bytes=0-15" }
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-type")).toBe("video/mp4");
    expect(rangeRes.headers.get("accept-ranges")).toBe("bytes");
    expect(rangeRes.headers.get("content-length")).toBe("16");
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 0-15/${videoFile.length}`);
    expect(Buffer.from(await rangeRes.arrayBuffer()).equals(videoFile.subarray(0, 16))).toBe(true);

    // Open-ended and suffix Range requests
    const tailStart = videoFile.length - 10;
    const openRangeRes = await fetch(`${base}/court-assets/emperor-throne.mp4`, {
      headers: { range: `bytes=${tailStart}-` }
    });
    expect(openRangeRes.status).toBe(206);
    expect(openRangeRes.headers.get("content-range")).toBe(`bytes ${tailStart}-${videoFile.length - 1}/${videoFile.length}`);
    expect(Buffer.from(await openRangeRes.arrayBuffer()).equals(videoFile.subarray(tailStart))).toBe(true);

    const suffixRangeRes = await fetch(`${base}/court-assets/emperor-throne.mp4`, {
      headers: { range: "bytes=-10" }
    });
    expect(suffixRangeRes.status).toBe(206);
    expect(Buffer.from(await suffixRangeRes.arrayBuffer()).equals(videoFile.subarray(tailStart))).toBe(true);

    // Unsatisfiable range returns 416
    const badRangeRes = await fetch(`${base}/court-assets/emperor-throne.mp4`, {
      headers: { range: `bytes=${videoFile.length + 100}-` }
    });
    expect(badRangeRes.status).toBe(416);
    expect(badRangeRes.headers.get("content-range")).toBe(`bytes */${videoFile.length}`);

    // Path-traversal and unsafe basename rejection
    expect(await rawGetStatus(base, "/court-assets/../.env")).toBe(400);
    expect(await rawGetStatus(base, "/court-assets/%2e%2e/package.json")).toBe(400);
    expect(await rawGetStatus(base, "/court-assets/%2e%2e%2fpackage.json")).toBe(400);
    expect(await rawGetStatus(base, "/court-assets/..%5cpackage.json")).toBe(400);
    expect((await fetch(`${base}/court-assets/sub/emperor-throne.mp4`)).status).toBe(400);
    expect((await fetch(`${base}/court-assets/bad..name.mp4`)).status).toBe(400);
    expect((await fetch(`${base}/court-assets/.hidden.png`)).status).toBe(400);
    expect((await fetch(`${base}/court-assets/script.js`)).status).toBe(400);

    // Missing file returns 404
    expect((await fetch(`${base}/court-assets/nonexistent.mp4`)).status).toBe(404);

    // Serves png/webp/svg with exact Content-Types and handles missing video directory fallback cleanly
    const customAssets = mkdtempSync(join(tmpdir(), "sedena-assets-"));
    writeFileSync(join(customAssets, "badge.png"), Buffer.from([1, 2, 3]));
    writeFileSync(join(customAssets, "banner.webp"), Buffer.from([4, 5, 6]));
    writeFileSync(join(customAssets, "crest.svg"), "<svg/>");

    const customBase = await startCourtServer(tmpRuns(), async () => undefined, 3, { courtAssetsDir: customAssets });
    const pngRes = await fetch(`${customBase}/court-assets/badge.png`);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("content-type")).toBe("image/png");

    const webpRes = await fetch(`${customBase}/court-assets/banner.webp`);
    expect(webpRes.status).toBe(200);
    expect(webpRes.headers.get("content-type")).toBe("image/webp");

    const svgRes = await fetch(`${customBase}/court-assets/crest.svg`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("content-type")).toBe("image/svg+xml");

    // When emperor-throne.mp4 is missing, the asset endpoint 404s and GET /court still renders with dark-stone fallback
    expect((await fetch(`${customBase}/court-assets/emperor-throne.mp4`)).status).toBe(404);
    const fallbackCourt = await fetch(`${customBase}/court`);
    expect(fallbackCourt.status).toBe(200);
    const fallbackHtml = await fallbackCourt.text();
    expect(fallbackHtml).toContain("throne-backdrop");
    expect(fallbackHtml).toContain("useFallback");
    expect(fallbackHtml).toContain("is-fallback");
  });

  it("enforces localhost-only courtroom POST actions, strict Check 4 merge guard, gate re-check, fix-all, leave, and custom orders", async () => {
    const runsDir = tmpRuns();
    const ledger = new Ledger(runsDir, () => new Date("2026-12-21T07:05:00Z"));
    const log = new RunLog(runsDir, () => new Date("2026-12-21T07:05:00Z"));

    await ledger.create({
      id: "inc-verified",
      kind: "incident",
      state: "pr_opened",
      count: 2,
      stepsDone: ["investigate", "fix_1", "verify_1", "pr_1", "gate_1", "conclude"],
      prUrl: "https://github.com/o/shop/pull/20",
      evidence: {
        fix_1: { commit: "c20" },
        pr_1: { number: 20, url: "https://github.com/o/shop/pull/20" },
        gate_1: { qualityGate: { status: "passed", output: "OK" } }
      }
    });
    await ledger.create({
      id: "inc-not-checked",
      kind: "incident",
      state: "pr_opened",
      count: 1,
      stepsDone: ["investigate", "fix_1", "verify_1", "pr_1", "gate_1", "conclude"],
      prUrl: "https://github.com/o/shop/pull/21",
      evidence: {
        fix_1: { commit: "c21" },
        pr_1: { number: 21, url: "https://github.com/o/shop/pull/21" },
        gate_1: { qualityGate: { status: "not_checked", output: "timed out" } }
      }
    });
    await ledger.create({
      id: "inc-checking",
      kind: "incident",
      state: "checking_gate",
      count: 1,
      stepsDone: ["investigate", "fix_1", "verify_1", "pr_1"],
      evidence: {
        investigate: {
          diagnosis: { cause: "bug", files: ["src/cart.ts"], lines: [] },
          sonar: { status: "found", issueKey: "AX10", ruleKey: "typescript:S3981", file: "src/cart.ts", message: "m", createdDaysAgo: 3 }
        },
        fix_1: { commit: "c22" },
        pr_1: { number: 22, url: "https://github.com/o/shop/pull/22" }
      }
    });
    await ledger.create({
      id: "inc-failed",
      kind: "incident",
      state: "left_for_you",
      count: 1,
      stepsDone: ["investigate", "fix_1", "verify_1", "conclude"],
      evidence: {
        investigate: {
          diagnosis: { cause: "bug", files: ["src/a.ts"], lines: [] },
          sonar: { status: "not_checked", reason: "none" }
        },
        fix_1: { commit: "c23" },
        conclude: { outcome: "left_for_you", because: ["check 3 failed"] }
      }
    });
    await ledger.create({
      id: "inc-waiting",
      kind: "sweep",
      state: "waiting",
      parentId: "inc-verified"
    });

    const queued: string[] = [];
    const mergedPrs: number[] = [];
    const fakeSonar = {
      pullRequestAnalysis: async (pr: number) => (pr === 22 ? { qualityGate: "OK", commit: "c22" } : { qualityGate: "NONE" }),
      issuesOnPullRequest: async () => []
    } as unknown as SonarClient;

    const base = await startCourtServer(runsDir, async () => undefined, 5, {
      enqueue: (id) => queued.push(id),
      github: {
        mergePullRequest: async (num) => {
          mergedPrs.push(num);
          return { merged: true, sha: `sha-${num}`, message: "merged" };
        }
      },
      sonar: fakeSonar,
      gate: { timeoutMs: 20, intervalMs: 5, sleep: async () => undefined },
      log
    });

    // Localhost-only and method guards
    expect(await rawPostStatus(base, "/api/court/fix-all", { host: "evil.example:8787" })).toBe(403);
    expect(await rawPostStatus(base, "/api/court/leave", { origin: "https://evil.example" })).toBe(403);
    expect((await fetch(`${base}/api/court/fix-all`)).status).toBe(405);

    // Merge guard refuses non-passed PRs (inc-not-checked & inc-checking) while merging only passed PR #20
    const refuseTargeted = await fetch(`${base}/api/court/approve-verified`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ itemIds: ["inc-not-checked", "inc-checking"] })
    });
    expect(refuseTargeted.status).toBe(409);
    const refuseJson = (await refuseTargeted.json()) as { ok: boolean; merged: unknown[]; refused: Array<{ id: string; reason: string }> };
    expect(refuseJson.ok).toBe(false);
    expect(refuseJson.merged).toEqual([]);
    expect(refuseJson.refused.map((r) => r.id).sort((a, b) => a.localeCompare(b))).toEqual(["inc-checking", "inc-not-checked"]);
    expect(mergedPrs).toEqual([]);

    // Re-checking gates promotes inc-checking (#22) when SonarQube passes, while leaving inc-not-checked (#21) not_checked
    const recheckRes = await fetch(`${base}/api/court/approve-verified`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recheckGate: true })
    });
    expect(recheckRes.status).toBe(200);
    expect((await ledger.get("inc-checking"))?.state).toBe("pr_opened");

    // Now Approve verified merges #20 and #22, and refuses #21
    const approveRes = await fetch(`${base}/api/court/approve-verified`, { method: "POST" });
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as { ok: boolean; merged: Array<{ prNumber: number }>; refused: Array<{ id: string }> };
    expect(approveJson.ok).toBe(true);
    expect(approveJson.merged.map((m) => m.prNumber).sort((a, b) => a - b)).toEqual([20, 22]);
    expect(approveJson.refused.map((r) => r.id)).toEqual(["inc-not-checked"]);
    expect(mergedPrs.sort((a, b) => a - b)).toEqual([20, 22]);
    expect((await ledger.get("inc-verified"))?.state).toBe("pr_merged");
    expect((await ledger.get("inc-checking"))?.state).toBe("pr_merged");

    // Fix all re-enqueues eligible open/left_for_you/failed items (inc-failed) and preserves its investigate step
    const fixRes = await fetch(`${base}/api/court/fix-all`, { method: "POST" });
    expect(fixRes.status).toBe(200);
    expect(await fixRes.json()).toMatchObject({ ok: true, queued: ["inc-failed"] });
    expect(queued).toEqual(["inc-failed"]);
    const resetItem = (await ledger.get("inc-failed"))!;
    expect(resetItem.state).toBe("open");
    expect(resetItem.stepsDone).toEqual(["investigate"]);

    // Leave marks waiting/pending items left_for_human without closing PRs
    const leaveRes = await fetch(`${base}/api/court/leave`, { method: "POST" });
    expect(leaveRes.status).toBe(200);
    const leaveJson = (await leaveRes.json()) as { ok: boolean; deferred: string[] };
    expect(leaveJson.ok).toBe(true);
    expect(leaveJson.deferred).toContain("inc-waiting");
    expect((await ledger.get("inc-waiting"))?.state).toBe("left_for_human");
    expect((await ledger.get("inc-not-checked"))?.prUrl).toBe("https://github.com/o/shop/pull/21");

    // Other order validates empty input and saves valid decrees to court-orders.jsonl + run log
    const badOrder = await fetch(`${base}/api/court/order`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ order: "   " })
    });
    expect(badOrder.status).toBe(400);

    const okOrder = await fetch(`${base}/api/court/order`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ order: "Merge #21 manually after lunch" })
    });
    expect(okOrder.status).toBe(200);
    expect(await okOrder.json()).toMatchObject({ ok: true, saved: true, runnerActive: true });
    expect(readFileSync(join(runsDir, "court-orders.jsonl"), "utf8")).toContain("Merge #21 manually after lunch");
  });

  it("collects live SonarCloud quality metrics when reachable and falls back gracefully when offline or rate-limited", async () => {
    const liveFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("component=Iamritupatil_Sedena")) {
        return new Response(
          JSON.stringify({
            component: {
              measures: [
                { metric: "coverage", value: "84.2" },
                { metric: "duplicated_lines_density", value: "0.0" },
                { metric: "security_hotspots_reviewed", value: "100.0" },
                { metric: "bugs", value: "1" },
                { metric: "vulnerabilities", value: "0" },
                { metric: "code_smells", value: "4" }
              ]
            }
          }),
          { status: 200 }
        );
      }
      if (url.includes("api/measures/component") && url.includes("demo-shop")) {
        return new Response(JSON.stringify({ component: { measures: [{ metric: "coverage", value: "74.5" }] } }), { status: 200 });
      }
      return new Response(JSON.stringify({ total: 12 }), { status: 200 });
    }) as Fetch;

    const live = await collectQualityMetrics({ fetch: liveFetch, skipNetwork: false, now: () => 1_700_000_000_000 });
    expect(live.sedena).toMatchObject({ source: "live_sonarcloud", sonarCoveragePct: 84.2, bugs: 1, vulnerabilities: 0, codeSmells: 4 });
    expect(live.demoShop).toMatchObject({ source: "live_sonarcloud", sonarCoveragePct: 74.5, openIssues: 12 });

    const failingFetch = (async () => new Response("rate limited", { status: 429 })) as Fetch;
    const fallback = await collectQualityMetrics({ fetch: failingFetch, skipNetwork: false, now: () => 1_700_000_000_000 });
    expect(fallback.sedena).toMatchObject({ source: "verified_baseline", sonarCoveragePct: 80.5, bugs: 2, vulnerabilities: 27, codeSmells: 10 });
    expect(fallback.demoShop).toMatchObject({ source: "verified_baseline", sonarCoveragePct: 47.6, openIssues: 16 });
  });

  it("validates loopback addresses via octet parsing and ::1 / ::ffff: handling", () => {
    for (const addr of ["127.0.0.1", "127.0.0.0", "127.255.255.254", "::1", "::ffff:127.0.0.1", "::FFFF:127.42.0.1"]) {
      expect(isLoopbackAddress(addr)).toBe(true);
    }
    for (const addr of ["", "128.0.0.1", "10.0.0.1", "::ffff:10.0.0.1", "127.0.0.256", "127.0.0", "0177.0.0.1", "localhost"]) {
      expect(isLoopbackAddress(addr)).toBe(false);
    }
    const reqFor = (remoteAddress: string) => ({ socket: { remoteAddress }, headers: { host: "localhost:8787" } }) as unknown as IncomingMessage;
    expect(isLocalhostRequest(reqFor("::ffff:127.1.2.3"))).toBe(true);
    expect(isLocalhostRequest(reqFor("::1"))).toBe(true);
    expect(isLocalhostRequest(reqFor("::ffff:10.0.0.1"))).toBe(false);
  });

  it("handles empty ledger/status states, missing dates, fallback routes, prevented fires, anticheat tags, and quality metric caching", async () => {
    const emptyRunsDir = tmpRuns();

    // Missing runsDir -> resolveReportDate falls back to today's local date
    const today = await resolveReportDate(emptyRunsDir);
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await resolveReportDate(emptyRunsDir, "not-a-date")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await resolveReportDate(emptyRunsDir, "2026-11-05")).toBe("2026-11-05");

    // Empty ledger/run log status state via collectCourtStatus and HTTP GET routes
    const emptyStatus = await collectCourtStatus(emptyRunsDir);
    expect(emptyStatus.items).toEqual([]);
    expect(emptyStatus.sweepQueue).toEqual([]);
    expect(emptyStatus.lastHeartbeat).toBeNull();
    expect(emptyStatus.liveSummary).toMatchObject({
      totalRawErrors: 0,
      uniqueIncidents: 0,
      dedupPct: 0,
      prsOpened: 0
    });

    const emptyHtml = await renderEdictHtml(emptyRunsDir);
    expect(emptyHtml).toContain("What went wrong (0)");
    expect(emptyHtml).toContain("<li>Nothing went wrong.</li>");
    expect(emptyHtml).toContain("<li>None.</li>");
    expect(emptyHtml).toContain("<li>No fixes rejected.</li>");
    expect(emptyHtml).toContain("<li>None (single uninterrupted run).</li>");
    expect(emptyHtml).toContain("<li>No pull requests waiting for approval.</li>");
    expect(emptyHtml).toContain("uptime 0s");

    // Unknown GET routes return 404 even when court is enabled, and fallback date resolution picks night-*.jsonl then report-*.md
    const seededRuns = tmpRuns();
    const ledger = new Ledger(seededRuns, () => new Date("2026-12-22T05:00:00Z"));
    const log = new RunLog(seededRuns, () => new Date("2026-12-22T05:00:00Z"));
    await log.append({ event: "sedena.started", pid: 7 });

    // Only night-*.jsonl exists -> resolves to log date
    expect(await resolveReportDate(seededRuns)).toBe("2026-12-22");

    // report-*.md takes precedence over night-*.jsonl, and malformed report lead without '## ' is ignored
    writeFileSync(join(seededRuns, "report-2026-12-23.md"), "# Header only without sections\nLead without h2\n");
    expect(await resolveReportDate(seededRuns)).toBe("2026-12-23");

    // Seed fixed sweep item + anticheat hit + failed/skipped stages + non-http PR URL + attempt 2
    await ledger.create({
      id: "inc-main",
      kind: "incident",
      state: "pr_opened",
      stepsDone: ["investigate", "fix_1", "verify_1", "pr_1", "fix_2", "verify_2", "pr_2", "gate_2"],
      prUrl: "javascript:alert(1)",
      evidence: {
        investigate: {
          diagnosis: { cause: "c", files: ["src/a.ts"], lines: [] },
          sonar: { status: "found", issueKey: "K1", ruleKey: "ts:S1", file: "src/a.ts", message: "m", createdDaysAgo: 1 }
        },
        fix_2: { commit: "c2" },
        verify_2: {
          failsOnBase: { status: "passed", output: "" },
          passesOnFix: { status: "passed", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: [{ rule: "empty_catch", file: "src/a.ts", line: 10, snippet: "catch {}" }]
        },
        pr_2: { number: 30, url: "https://github.com/o/shop/pull/30" },
        gate_2: { qualityGate: { status: "failed", output: "ERR" } }
      }
    });
    await ledger.create({
      id: "inc-main-sweep-1",
      kind: "sweep",
      state: "pr_opened",
      parentId: "inc-main",
      stepsDone: ["fix_1", "verify_1", "pr_1", "gate_1"],
      prUrl: "https://github.com/o/shop/pull/31",
      evidence: {
        investigate: {
          diagnosis: { cause: "sibling fix", files: ["src/b.ts"], lines: [] },
          sonar: { status: "found", issueKey: "K2", ruleKey: "ts:S1", file: "src/b.ts", message: "m", createdDaysAgo: 1 }
        },
        fix_1: { commit: "c3" },
        verify_1: {
          failsOnBase: { status: "not_checked", output: "" },
          passesOnFix: { status: "not_checked", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: []
        },
        pr_1: { number: 31, url: "https://github.com/o/shop/pull/31" },
        gate_1: { skipped: "no commit" }
      }
    });
    await ledger.create({
      id: "inc-err",
      kind: "incident",
      state: "fixing",
      stepsDone: ["investigate"],
      evidence: {
        fix_1_error: "failed"
      }
    });
    expect(prUrlOf((await ledger.get("inc-err"))!)).toBeUndefined();

    // Also test lead spend reconciliation leaving unrelated dollar amounts untouched
    writeFileSync(
      join(seededRuns, "report-2026-12-23.md"),
      "# Sedena Night Report — 2026-12-23\n\nSpend was $0.1000 against $3.00 budget.\n\n## Summary\n- ok\n"
    );
    await recordCost(seededRuns, { who: "investigator", itemId: "inc-main", costUsd: 0.1 });
    await recordCost(seededRuns, { who: "reporter", itemId: "report", costUsd: 0.02 });

    const populatedHtml = await renderEdictHtml(seededRuns);
    expect(populatedHtml).toContain("src/b.ts, ts:S1");
    expect(populatedHtml).toContain("anti-cheat empty_catch");
    expect(populatedHtml).toContain("javascript:alert(1)");
    expect(populatedHtml).not.toContain('href="javascript:alert(1)"');
    expect(populatedHtml).toContain("Spend was $0.1200 against $3.00 budget.");

    // Fallback HTTP routes when court is attached
    const base = await startCourtServer(seededRuns);
    expect((await fetch(`${base}/nonexistent-route`)).status).toBe(404);
    expect((await fetch(`${base}/report?date=2026-12-23`)).status).toBe(200);

    // Network rejection inside collectQualityMetrics falls back to verified_baseline, and default cache path caches
    const throwingFetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as Fetch;
    const offlineMetrics = await collectQualityMetrics({ fetch: throwingFetch, skipNetwork: false, now: () => 1_700_000_000_000 });
    expect(offlineMetrics.sedena.source).toBe("verified_baseline");
    expect(offlineMetrics.demoShop.source).toBe("verified_baseline");

    const origFetch = globalThis.fetch;
    globalThis.fetch = throwingFetch as unknown as typeof fetch;
    try {
      const cached1 = await collectQualityMetrics({ skipNetwork: false, now: () => 1_800_000_000_000 });
      const cached2 = await collectQualityMetrics({ skipNetwork: false, now: () => 1_800_000_010_000 });
      expect(cached1).toBe(cached2);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("renders not_checked items in What went wrong and Left for you, a clean night, two-day shift dates, collapsed restarts, and a short herald script", async () => {
    // 1. Clean night + two-day shift window
    const cleanRuns = tmpRuns();
    let t = Date.parse("2026-12-21T11:59:00Z");
    const clock = () => new Date(t);
    const cleanLedger = new Ledger(cleanRuns, clock);
    const cleanLog = new RunLog(cleanRuns, clock);

    await cleanLedger.create({
      id: "inc-ok",
      kind: "incident",
      state: "pr_opened",
      count: 3,
      prUrl: "https://github.com/o/shop/pull/40",
      evidence: {
        verify_1: {
          failsOnBase: { status: "passed", output: "" },
          passesOnFix: { status: "passed", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: []
        },
        gate_1: { qualityGate: { status: "passed", output: "OK" } }
      }
    });
    await cleanLog.append({ event: "sedena.started", pid: 1 });
    t = Date.parse("2026-12-22T16:02:00Z");
    await cleanLog.append({ event: "sedena.stopped", pid: 1 });

    const cleanHtml = await renderEdictHtml(cleanRuns, { date: "2026-12-21" });
    expect(cleanHtml).toContain("21 Dec 11:59 – 22 Dec 16:02 UTC");
    expect(cleanHtml).toContain("What went wrong (0)");
    expect(cleanHtml).toContain("<li>Nothing went wrong.</li>");
    expect(cleanHtml).toContain("Fires put out (1)");
    expect(cleanHtml).toContain("Left for you (0)");

    // 2. Single-day shift window omits dates; not_checked PR uses plain words in What went wrong and stays in Fires put out + Left for you; restarts collapse notRepeated
    const ncRuns = tmpRuns();
    let t2 = Date.parse("2026-12-21T11:59:00Z");
    const clock2 = () => new Date(t2);
    const ncLedger = new Ledger(ncRuns, clock2);
    const ncLog = new RunLog(ncRuns, clock2);

    await ncLedger.create({
      id: "inc-nc",
      kind: "incident",
      state: "pr_opened",
      count: 5,
      prUrl: "https://github.com/o/shop/pull/15",
      evidence: {
        verify_1: {
          failsOnBase: { status: "passed", output: "" },
          passesOnFix: { status: "passed", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: []
        },
        gate_1: { qualityGate: { status: "not_checked", output: "quality gate OK, but there is no original SonarQube issue to confirm gone" } }
      }
    });
    await ncLog.append({ event: "sedena.started", pid: 10 });
    await ncLog.append({ event: "step.started", id: "inc-nc", step: "investigate", pid: 10 });
    await ncLog.append({ event: "step.finished", id: "inc-nc", step: "investigate", pid: 10, skipped: null });
    t2 = Date.parse("2026-12-21T16:02:00Z");
    await ncLog.append({ event: "sedena.started", pid: 20 });

    const ncHtml = await renderEdictHtml(ncRuns, { date: "2026-12-21" });
    expect(ncHtml).toContain('<div class="edict-stat-val">11:59–16:02 UTC</div>');
    expect(ncHtml).toContain("21 Dec 11:59 to 16:02 UTC");
    expect(ncHtml).toContain("What went wrong (2)");
    expect(ncHtml).toContain("SonarQube&#39;s gate passed, but it had never flagged this line, so I could not prove the original problem is gone. I left it for you.");
    expect(ncHtml).toContain("Fires put out (1)");
    expect(ncHtml).toContain("Left for you (1)");
    expect(ncHtml).toContain("https://github.com/o/shop/pull/15");
    expect(ncHtml).toContain("quality gate OK, but there is no original SonarQube issue to confirm gone");
    expect(ncHtml).toContain('<details class="edict-dossier"><summary>Not repeated (1 step(s))</summary>');
    expect(ncHtml).not.toContain('<details class="edict-dossier" open');

    // 3. Herald script: fixed template, problems first, merged + waiting counts, SonarQube line when notChecked > 0, short enough for < 45s speech
    const zeroScript = buildHeraldScript({
      date: "2026-12-21",
      notCheckedCount: 0,
      leftForHumanCount: 0,
      rejectedCount: 0,
      restartsCount: 0,
      firesPutOutCount: 0,
      preventedFixedCount: 0,
      preventedFoundCount: 0,
      totalRawErrors: 0,
      uniqueIncidents: 0,
      spendUsd: 0,
      budgetUsd: 3,
      prsMergedCount: 0,
      prsToApproveCount: 0
    });
    expect(zeroScript).toContain("bad news: there is none");
    expect(zeroScript).not.toContain("SonarQube could not vouch for them");
    expect(zeroScript).toContain("zero fires");
    expect(zeroScript).toContain("no sibling bugs");
    expect(zeroScript).toContain("0 pull requests were merged");
    expect(zeroScript.split(/\s+/).length).toBeLessThan(90);

    const oneScript = buildHeraldScript({
      date: "2026-12-21",
      notCheckedCount: 1,
      leftForHumanCount: 1,
      rejectedCount: 1,
      restartsCount: 1,
      firesPutOutCount: 1,
      preventedFixedCount: 1,
      preventedFoundCount: 1,
      totalRawErrors: 1,
      uniqueIncidents: 1,
      spendUsd: 0.45,
      budgetUsd: 3,
      prsMergedCount: 0,
      prsToApproveCount: 1
    });
    expect(oneScript.indexOf("trouble:")).toBeLessThan(oneScript.indexOf("put out"));
    expect(oneScript).toContain("1 fix has an unverified check");
    expect(oneScript).toContain("SonarQube could not vouch for them, so neither will I.");
    expect(oneScript).toContain("1 item was left for mortal hands");
    expect(oneScript).toContain("1 bad patch");
    expect(oneScript).toContain("1 time");
    expect(oneScript).toContain("1 fire and prevented 1 of 1 sibling bug, turning 1 crash into 1 incident");
    expect(oneScript).toContain("0 pull requests were merged, and 1 pull request awaits your seal");
    expect(oneScript.split(/\s+/).length).toBeLessThan(90);

    const manyScript = buildHeraldScript({
      date: "2026-12-21",
      notCheckedCount: 2,
      leftForHumanCount: 3,
      rejectedCount: 2,
      restartsCount: 3,
      firesPutOutCount: 4,
      preventedFixedCount: 6,
      preventedFoundCount: 6,
      totalRawErrors: 2328,
      uniqueIncidents: 4,
      spendUsd: 1.4005,
      budgetUsd: 3,
      prsMergedCount: 8,
      prsToApproveCount: 2
    });
    expect(manyScript).toContain("2 fixes have unverified checks");
    expect(manyScript).toContain("SonarQube could not vouch for them, so neither will I.");
    expect(manyScript).toContain("3 items were left for mortal hands");
    expect(manyScript).toContain("2 bad patches");
    expect(manyScript).toContain("3 times");
    expect(manyScript).toContain("4 fires and prevented 6 of 6 sibling bugs, turning 2328 crashes into 4 incidents");
    expect(manyScript).toContain("8 pull requests were merged, and 2 pull requests await your seal");
    expect(manyScript.split(/\s+/).length).toBeLessThan(90);
  });

  it("reconciles court.pr_merged events everywhere in the court edict and formats idle restarts plainly", async () => {
    const runsDir = tmpRuns();
    let t = Date.parse("2026-12-21T12:00:00Z");
    const clock = () => new Date(t);
    const ledger = new Ledger(runsDir, clock);
    const log = new RunLog(runsDir, clock);

    await ledger.create({
      id: "inc-merged",
      kind: "incident",
      state: "pr_opened",
      count: 5,
      prUrl: "https://github.com/o/shop/pull/7",
      evidence: {
        verify_1: {
          failsOnBase: { status: "passed", output: "" },
          passesOnFix: { status: "passed", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: []
        },
        gate_1: { qualityGate: { status: "passed", output: "OK" } }
      }
    });
    await ledger.create({
      id: "inc-merged-sweep-1",
      kind: "sweep",
      state: "pr_opened",
      parentId: "inc-merged",
      prUrl: "https://github.com/o/shop/pull/8",
      evidence: {
        investigate: {
          diagnosis: { cause: "sibling", files: ["src/routes/checkout.ts"], lines: [] },
          sonar: { status: "found", issueKey: "AX2", ruleKey: "typescript:S3981", file: "src/routes/checkout.ts", message: "m", createdDaysAgo: 1 }
        },
        verify_1: {
          failsOnBase: { status: "passed", output: "" },
          passesOnFix: { status: "passed", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: []
        },
        gate_1: { qualityGate: { status: "passed", output: "OK" } }
      }
    });
    await ledger.create({
      id: "inc-waiting",
      kind: "incident",
      state: "pr_opened",
      count: 2,
      prUrl: "https://github.com/o/shop/pull/15",
      evidence: {
        verify_1: {
          failsOnBase: { status: "passed", output: "" },
          passesOnFix: { status: "passed", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: []
        },
        gate_1: { qualityGate: { status: "not_checked", output: "quality gate OK, but there is no original SonarQube issue to confirm gone" } }
      }
    });

    await log.append({ event: "sedena.started", pid: 10 });
    t = Date.parse("2026-12-21T12:02:34Z");
    await log.append({ event: "sedena.stopped", pid: 10 });
    t = Date.parse("2026-12-21T12:03:05Z");
    await log.append({ event: "sedena.started", pid: 20 });
    await log.append({ event: "court.pr_merged", id: "inc-merged", prNumber: 7, url: "https://github.com/o/shop/pull/7" });
    await log.append({ event: "court.pr_merged", id: "inc-merged-sweep-1", prNumber: 8, url: "https://github.com/o/shop/pull/8" });

    const status = await collectCourtStatus(runsDir);
    expect(status.items.find((i) => i.id === "inc-merged")?.state).toBe("pr_merged");
    expect(status.items.find((i) => i.id === "inc-merged-sweep-1")?.state).toBe("pr_merged");
    expect(status.items.find((i) => i.id === "inc-waiting")?.state).toBe("pr_opened");
    expect(status.sweepQueue[0]?.state).toBe("pr_merged");

    const html = await renderEdictHtml(runsDir, { date: "2026-12-21" });
    expect(html).toContain("<strong>inc-merged</strong><span class=\"edict-tag edict-tag--ok\">pr_merged</span>");
    expect(html).toContain("<strong>inc-merged-sweep-1</strong><span class=\"edict-tag edict-tag--ok\">pr_merged</span>");
    expect(html).toContain("21 Dec 12:02 to 12:03 UTC — nothing was in progress");
    expect(html).toContain("(0 resumed, 0 not repeated)");
    expect(html).toContain("2 pull requests were merged, and 1 pull request awaits your seal in the courtroom.");
    expect(html).toContain("SonarQube could not vouch for them, so neither will I.");
    // Approval links section at bottom only lists the unmerged PR (#15), not #7 or #8.
    const approvalSlice = html.slice(html.indexOf("The watch ends. Vale."));
    expect(approvalSlice).toContain("https://github.com/o/shop/pull/15");
    expect(approvalSlice).not.toContain("https://github.com/o/shop/pull/7");
    expect(approvalSlice).not.toContain("https://github.com/o/shop/pull/8");
  });
});
