import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordCost } from "../src/cost/meter.ts";
import { createIngestServer } from "../src/ingest/server.ts";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";
import type { ErrorReport } from "../src/watcher/watcher.ts";

const servers: Array<{ close: () => void }> = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

const tmpRuns = () => join(mkdtempSync(join(tmpdir(), "sedena-court-")), "runs");

async function startCourtServer(runsDir: string, handle: (r: ErrorReport) => Promise<unknown> = async () => undefined, budgetUsd = 3) {
  const server = createIngestServer(handle, () => {}, { runsDir, budgetUsd });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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
      prUrl: "https://github.com/o/shop/pull/11",
      rejections: [{ step: "verify_1", reasons: ["anti-cheat (empty_catch): empty catch"], at: "2026-12-21T03:00:00Z" }],
      evidence: {
        investigate: {
          diagnosis: { cause: "sibling", files: ["src/routes/checkout.ts"], lines: [] },
          sonar: { status: "found", issueKey: "AX2", ruleKey: "typescript:S3981", file: "src/routes/checkout.ts", message: "m", createdDaysAgo: 5 }
        },
        fix_1: {},
        verify_1: {
          failsOnBase: { status: "not_checked", output: "no crash" },
          passesOnFix: { status: "not_checked", output: "no crash" },
          fullSuite: { status: "failed", output: "1 failed" },
          anticheat: []
        },
        pr_1: { number: 11 }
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
      checks: { failsOnBase: "not checked", passesOnFix: "not checked", fullSuite: "failed", qualityGate: "not checked" }
    });
    expect(statusJson.sweepQueue).toEqual([expect.objectContaining({ id: "inc-1-sweep-1", file: "src/routes/checkout.ts" })]);

    const dashRes = await fetch(`${base}/`);
    expect(dashRes.status).toBe(200);
    const dashHtml = await dashRes.text();
    expect(dashHtml).toContain("/api/status");
    expect(dashHtml).toContain("5000");
    expect(dashHtml).toContain("/report");

    const cssRes = await fetch(`${base}/court.css`);
    expect(cssRes.status).toBe(200);
    const css = await cssRes.text();
    expect(css).toContain("--font-serif");
    expect(css).toContain("prefers-reduced-motion: reduce");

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
    expect(reportHtml).toContain("Left for you (1)");
    expect(reportHtml).toContain("Caught myself (1)");
    expect(reportHtml).toContain("Restarts (1)");
    expect(reportHtml).toContain("SonarQube PR gate: not checked");
    expect(reportHtml).toContain("$0.4700 / $5.00 budget");
    expect(reportHtml).toContain("Hear the herald");
    expect(reportHtml).toContain("speechSynthesis");
    expect(reportHtml).toContain("The watch ends. Vale.");
    expect(reportHtml).toContain("https://github.com/o/shop/pull/10");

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
});
