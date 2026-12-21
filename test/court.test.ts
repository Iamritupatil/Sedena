import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordCost } from "../src/cost/meter.ts";
import { createIngestServer } from "../src/ingest/server.ts";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";
import type { ErrorReport } from "../src/watcher/watcher.ts";

const servers: Array<{ close: () => void }> = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

const tmpRuns = () => join(mkdtempSync(join(tmpdir(), "sedena-court-")), "runs");

async function startCourtServer(
  runsDir: string,
  handle: (r: ErrorReport) => Promise<unknown> = async () => undefined,
  budgetUsd = 3,
  courtAssetsDir?: string
) {
  const server = createIngestServer(handle, () => {}, { runsDir, budgetUsd, ...(courtAssetsDir ? { courtAssetsDir } : {}) });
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
    };
    expect(statusJson.heartbeats).toBe(2);
    expect(statusJson.budgetUsd).toBe(5);
    expect(statusJson.cost.totalUsd).toBeCloseTo(0.47, 5);
    expect(statusJson.restarts).toHaveLength(1);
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

    const dashRes = await fetch(`${base}/`);
    expect(dashRes.status).toBe(200);
    const dashHtml = await dashRes.text();
    expect(dashHtml).toContain("/api/status");
    expect(dashHtml).toContain("5000");
    expect(dashHtml).toContain("/report");
    expect(dashHtml).toContain("sedena-theme");
    expect(dashHtml).toContain("btn-arrow");
    expect(dashHtml).toContain("Censor rejections");
    expect(dashHtml).toContain("/court-assets/emperor-throne.mp4");
    expect(dashHtml).toContain("court-scrim");
    expect(dashHtml).toContain("autoplay muted loop playsinline");
    expect(dashHtml).toContain("brand-mark");
    expect(dashHtml).toContain("/sedena-mark.png");
    expect(dashHtml).not.toContain("M2 22V10");
    for (const office of ["Vigil", "Quaestor", "Faber", "Censor", "Aedile", "Scriba"]) {
      expect(dashHtml).toContain(office);
    }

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
    expect(css).toContain(".court-backdrop");
    expect(css).toContain(".court-scrim");
    expect(css).toContain('url("/sedena-mark.png")');

    const markRes = await fetch(`${base}/sedena-mark.png`);
    expect(markRes.status).toBe(200);
    expect(markRes.headers.get("content-type")).toBe("image/png");
    expect(markRes.headers.get("accept-ranges")).toBe("bytes");
    const markBytes = Buffer.from(await markRes.arrayBuffer());
    expect(markBytes.equals(readFileSync(resolve("web/public/sedena-mark.png")))).toBe(true);

    const reportRes = await fetch(`${base}/report`);
    expect(reportRes.status).toBe(200);
    const reportHtml = await reportRes.text();
    expect(reportHtml).toContain("A message from the night watch");
    expect(reportHtml).toContain("Break the seal");
    expect(reportHtml).toContain("ACTA DIURNA · 2026-12-21");
    expect(reportHtml).toContain("Ave. The watch reports:");
    expect(reportHtml).toContain("Quiet watch with one fire put out.");
    expect(reportHtml).toContain("bad &lt;input&gt;");
    expect(reportHtml).toContain("Fires put out (1)");
    expect(reportHtml).toContain("Fires prevented (0 of 1 found)");
    expect(reportHtml).toContain("Left for you (2)");
    expect(reportHtml).toContain("checking_gate");
    expect(reportHtml).toContain("left_for_you");
    expect(reportHtml).toContain("not_checked");
    expect(reportHtml).toContain("Caught myself (1)");
    expect(reportHtml).toContain("Restarts (1)");
    expect(reportHtml).toContain("SonarQube PR gate: not checked");
    expect(reportHtml).toContain("$0.4700 / $5.00 budget");
    expect(reportHtml).toContain("Hear the herald");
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

    // Reconciles an existing report lead that recorded pre-reporter spend so it matches Total spend.
    await recordCost(runsDir, { who: "reporter", costUsd: 0.01 });
    writeFileSync(
      join(runsDir, "report-2026-12-21.md"),
      "# Sedena Night Report — 2026-12-21\n\nQuiet watch, and the spend was $0.4700.\n\n## 🔥 Fires put out (1)\n- **inc-1**\n"
    );
    const reconciledHtml = await (await fetch(`${base}/report`)).text();
    expect(reconciledHtml).toContain("and the spend was $0.4800.");
    expect(reconciledHtml).not.toContain("and the spend was $0.4700.");
    expect(reconciledHtml).toContain("$0.4800 / $5.00 budget");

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
    const base = await startCourtServer(runsDir);

    // Full asset fetch for real emperor-throne.mp4
    const videoFile = readFileSync(resolve("assets/court/emperor-throne.mp4"));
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

    const customBase = await startCourtServer(tmpRuns(), async () => undefined, 3, customAssets);
    const pngRes = await fetch(`${customBase}/court-assets/badge.png`);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("content-type")).toBe("image/png");

    const webpRes = await fetch(`${customBase}/court-assets/banner.webp`);
    expect(webpRes.status).toBe(200);
    expect(webpRes.headers.get("content-type")).toBe("image/webp");

    const svgRes = await fetch(`${customBase}/court-assets/crest.svg`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("content-type")).toBe("image/svg+xml");

    // When emperor-throne.mp4 is missing, the asset endpoint 404s and GET / still renders with dark-stone CSS backdrop fallback
    expect((await fetch(`${customBase}/court-assets/emperor-throne.mp4`)).status).toBe(404);
    const fallbackDash = await fetch(`${customBase}/`);
    expect(fallbackDash.status).toBe(200);
    const fallbackHtml = await fallbackDash.text();
    expect(fallbackHtml).toContain("court-backdrop");
    expect(fallbackHtml).toContain("useFallback");
    expect(fallbackHtml).toContain("is-fallback");
  });
});
