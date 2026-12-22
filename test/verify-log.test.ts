import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { recordCost } from "../src/cost/meter.ts";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";
import { collectScorecard, verifyLogChain } from "../src/ledger/verify.ts";

const tmpRuns = () => join(mkdtempSync(join(tmpdir(), "sedena-verify-log-")), "runs");

describe("hash-chained RunLog and sedena verify-log", () => {
  it("verifies a multi-process hash chain, tolerates legacy unhashed prefix lines, and prints the shift scorecard", async () => {
    const runsDir = tmpRuns();
    let t = Date.parse("2026-12-21T00:00:00Z");
    const clock = () => new Date(t);
    const ledger = new Ledger(runsDir, clock);

    // Seed a legacy unhashed line first to verify backwards compatibility.
    const log1 = new RunLog(runsDir, clock);
    await log1.append({ event: "sedena.started", pid: 10 });
    const logFile = log1.fileFor(clock());
    const firstLine = JSON.parse(readFileSync(logFile, "utf8").trim()) as Record<string, unknown>;
    delete firstLine["prevHash"];
    delete firstLine["hash"];
    writeFileSync(logFile, `${JSON.stringify(firstLine)}\n`);

    // A restarted RunLog chains new SHA-256 entries onto GENESIS_HASH, then across its own restart.
    const log2 = new RunLog(runsDir, clock);
    await log2.append({ event: "heartbeat", pid: 10 });
    t += 60_000;
    await log2.append({ event: "step.started", id: "inc-1", step: "investigate", pid: 10 });
    t += 30_000;
    await log2.append({ event: "step.finished", id: "inc-1", step: "investigate", pid: 10, skipped: null });
    t += 30_000;
    await log2.append({ event: "sedena.started", pid: 20 });
    await log2.append({ event: "heartbeat", pid: 20 });

    const log3 = new RunLog(runsDir, clock);
    t += 60_000;
    await log3.append({ event: "heartbeat", pid: 20 });

    await ledger.create({
      id: "inc-1",
      kind: "incident",
      state: "pr_opened",
      count: 9,
      prUrl: "https://github.com/o/shop/pull/1",
      evidence: {
        fix_1: {},
        gate_1: { qualityGate: { status: "passed", output: "OK" } }
      }
    });
    await ledger.create({
      id: "inc-2",
      kind: "incident",
      state: "pr_opened",
      count: 1,
      prUrl: "https://github.com/o/shop/pull/2",
      evidence: {
        fix_1: {},
        gate_1: { qualityGate: { status: "not_checked", output: "timed out" } }
      }
    });
    await ledger.create({
      id: "inc-1-sweep-1",
      kind: "sweep",
      state: "left_for_you",
      parentId: "inc-1",
      rejections: [{ step: "verify_1", reasons: ["anti-cheat (empty_catch): empty catch"], at: "2026-12-21T00:02:00Z" }]
    });

    await recordCost(runsDir, { who: "investigator", itemId: "inc-1", costUsd: 0.1 });
    await recordCost(runsDir, { who: "fixer", itemId: "inc-2", costUsd: 0.3 });

    const card = await collectScorecard(runsDir, 3);
    expect(card.verification).toMatchObject({ ok: true, totalLines: 7, hashedLines: 6, legacyLines: 1, errors: [] });
    expect(card.heartbeats).toBe(3);
    expect(card.restarts).toBe(1);
    expect(card.totalRawErrors).toBe(10);
    expect(card.uniqueIncidents).toBe(2);
    expect(card.dedupPct).toBeCloseTo(80, 5);
    expect(card.prsOpened).toBe(2);
    expect(card.check4Passed).toBe(1);
    expect(card.check4NotChecked).toBe(2);
    expect(card.siblingsFound).toBe(1);
    expect(card.siblingsFixed).toBe(0);
    expect(card.rejections).toBe(1);
    expect(card.antiCheatCatches).toBe(1);
    expect(card.leftForYouCount).toBe(1);
    expect(card.totalSpendUsd).toBeCloseTo(0.4, 5);
    expect(card.costPerIncidentUsd).toBeCloseTo(0.2, 5);

    const out = execFileSync(process.execPath, ["src/cli.ts", "verify-log", "--runs-dir", runsDir], { encoding: "utf8" });
    expect(out).toContain("sedena verify-log: OK (1 file(s), 7 line(s): 6 hashed, 1 legacy)");
    expect(out).toContain("uptime:       2m 30s (active 30s, idle 2m 0s)");
    expect(out).toContain("heartbeats:   3 | restarts: 1");
    expect(out).toContain("errors:       10 raw -> 2 unique incident(s) (dedup 80.0%)");
    expect(out).toContain("PRs opened:   2 | Check 4: passed=1, failed=0, not_checked=2");
    expect(out).toContain("siblings:     0 fixed / 1 found");
    expect(out).toContain("rejections:   1 (anti-cheat: 1) | left_for_you: 1");
    expect(out).toContain("$0.4000 / $3.00 budget ($0.2000 / incident)");
  });

  it("detects modified, removed, or stripped lines and exits non-zero from sedena verify-log", async () => {
    const runsDir = tmpRuns();
    const log = new RunLog(runsDir, () => new Date("2026-12-21T01:00:00Z"));
    await log.append({ event: "sedena.started", pid: 1 });
    await log.append({ event: "heartbeat", pid: 1 });
    await log.append({ event: "sedena.stopped", pid: 1 });
    const file = log.fileFor(new Date("2026-12-21T01:00:00Z"));
    const original = readFileSync(file, "utf8").trim().split("\n");

    // 1. Modify line 2
    const modified = [...original];
    const row = JSON.parse(modified[1]!) as Record<string, unknown>;
    row["pid"] = 999;
    modified[1] = JSON.stringify(row);
    writeFileSync(file, `${modified.join("\n")}\n`);
    const modCheck = await verifyLogChain(runsDir);
    expect(modCheck.ok).toBe(false);
    expect(modCheck.errors.some((e) => e.includes("hash mismatch"))).toBe(true);

    const cliFail = spawnSync(process.execPath, ["src/cli.ts", "verify-log", "--runs-dir", runsDir], { encoding: "utf8" });
    expect(cliFail.status).toBe(1);
    expect(cliFail.stdout).toContain("sedena verify-log: FAILED");

    // 2. Remove middle line (line 2)
    writeFileSync(file, `${original[0]}\n${original[2]}\n`);
    const delCheck = await verifyLogChain(runsDir);
    expect(delCheck.ok).toBe(false);
    expect(delCheck.errors.some((e) => e.includes("prevHash mismatch"))).toBe(true);

    // 3. Strip hash fields after chain started
    const stripped = [...original];
    const row2 = JSON.parse(stripped[1]!) as Record<string, unknown>;
    delete row2["hash"];
    delete row2["prevHash"];
    stripped[1] = JSON.stringify(row2);
    writeFileSync(file, `${stripped.join("\n")}\n`);
    const stripCheck = await verifyLogChain(runsDir);
    expect(stripCheck.ok).toBe(false);
    expect(stripCheck.errors.some((e) => e.includes("unhashed line after hash chain started"))).toBe(true);
  });

  it("excludes stop-to-start downtime from uptime and counts totals from night-*.jsonl on a fresh clone", async () => {
    const runsDir = tmpRuns();
    let t = Date.parse("2026-12-21T00:00:00Z");
    const log = new RunLog(runsDir, () => new Date(t));

    // Session 1: 2m running, then stopped cleanly.
    await log.append({ event: "sedena.started", pid: 1 });
    await log.append({ event: "incident.opened", id: "inc-a", type: "TypeError", message: "boom" });
    await log.append({ event: "workflow.started", id: "inc-a", kind: "incident", pid: 1 });
    await log.append({ event: "step.finished", id: "inc-a", step: "investigate", pid: 1, skipped: null });
    await log.append({ event: "incident.repeat", id: "inc-a", count: 5 });
    await log.append({ event: "pr.opened", id: "inc-a", url: "https://github.com/o/shop/pull/1" });
    await log.append({ event: "item.pr_opened", id: "inc-a", attempt: 1, url: "https://github.com/o/shop/pull/1" });
    await log.append({ event: "workflow.finished", id: "inc-a", pid: 1, status: "succeeded", state: "pr_opened" });
    await log.append({ event: "sweep.queued", id: "inc-a-sweep-1", parent: "inc-a", issue: "K1", rule: "ts:S1", file: "src/a.ts", line: 1 });
    await log.append({ event: "sweep.queued", id: "inc-a-sweep-2", parent: "inc-a", issue: "K2", rule: "ts:S1", file: "src/b.ts", line: 2 });
    await log.append({ event: "sweep.queued", id: "inc-a-sweep-3", parent: "inc-a", issue: "K3" });
    await log.append({ event: "rejected", id: "inc-a-sweep-3", step: "verify_1", reasons: ["anti-cheat (empty_catch): bad"] });
    await log.append({ event: "item.left_for_you", id: "inc-a-sweep-3", attempt: 2, reasons: ["failed twice"] });
    await log.append({ event: "pr.opened", id: "inc-a-sweep-1", url: "https://github.com/o/shop/pull/2" });
    await log.append({ event: "pr.opened", id: "inc-a-sweep-2", url: "https://github.com/o/shop/pull/3" });
    await log.append({ event: "court.gate_rechecked", id: "inc-a-sweep-2", prNumber: 3, status: "passed" });
    await log.append({ event: "cost.recorded", who: "investigator", id: "inc-a", usd: 0.25, source: "reported" });
    await log.append({ event: "cost.recorded", who: "fixer", id: "inc-a-sweep-1", usd: 0.75, source: "omega_price_table" });
    t += 120_000;
    await log.append({ event: "sedena.stopped", pid: 1 });

    // 10-hour gap while stopped must be excluded from uptime.
    t += 10 * 3_600_000;
    await log.append({ event: "sedena.started", pid: 2 });
    await log.append({ event: "court.pr_merged", id: "inc-a", prNumber: 1, url: "https://github.com/o/shop/pull/1" });
    await log.append({ event: "court.pr_merged", id: "inc-a-sweep-1", prNumber: 2, url: "https://github.com/o/shop/pull/2" });
    await log.append({ event: "court.left_for_human", id: "inc-a-sweep-3", previousState: "left_for_you" });
    t += 180_000;
    await log.append({ event: "sedena.stopped", pid: 2 });

    const card = await collectScorecard(runsDir, 3);
    expect(card.uptimeMs).toBe(300_000);
    expect(card.restarts).toBe(1);
    expect(card.totalRawErrors).toBe(5);
    expect(card.uniqueIncidents).toBe(1);
    expect(card.prsOpened).toBe(3);
    expect(card.check4Passed).toBe(1);
    expect(card.siblingsFound).toBe(3);
    expect(card.siblingsFixed).toBe(2);
    expect(card.rejections).toBe(1);
    expect(card.antiCheatCatches).toBe(1);
    expect(card.leftForYouCount).toBe(1);
    expect(card.totalSpendUsd).toBeCloseTo(1, 5);
  });
});
