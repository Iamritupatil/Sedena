import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { functionModel } from "@future-agi/omega-core/testing";
import { recordCost } from "../src/cost/meter.ts";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";
import { collectReportFacts, generateReport } from "../src/report/reporter.ts";
import { checkMorningSchedule, nextDailySlot } from "../src/report/scheduler.ts";
import type { Fetch } from "../src/tools/sonar.ts";

const tmpRuns = () => join(mkdtempSync(join(tmpdir(), "sedena-report-")), "runs");

describe("reporter", () => {
  it("builds the full layout with exact numbers from the ledger, shows 'not checked', and sends Telegram once", async () => {
    const runsDir = tmpRuns();
    const ledger = new Ledger(runsDir, () => new Date("2026-12-21T06:55:00Z"));
    const log = new RunLog(runsDir, () => new Date("2026-12-21T06:55:00Z"));

    await ledger.create({
      id: "inc-1",
      kind: "incident",
      state: "pr_opened",
      count: 4,
      prUrl: "https://github.com/o/shop/pull/10",
      error: { type: "TypeError", message: "Reduce of empty array", stack: "s", url: "/cart/total", service: "shop-api" },
      evidence: {
        investigate: {
          diagnosis: { cause: "length < 0", files: ["src/routes/cart.ts"], lines: [] },
          sonar: { status: "found", issueKey: "AX1", ruleKey: "typescript:S3981", file: "src/routes/cart.ts", message: "m", createdDaysAgo: 12 }
        },
        fix_1: { number: 10 },
        verify_1: {
          failsOnBase: { status: "passed", output: "" },
          passesOnFix: { status: "passed", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: []
        },
        gate_1: { qualityGate: { status: "not_checked", output: "timed out" } }
      }
    });
    await ledger.create({
      id: "inc-1-sweep-1",
      kind: "sweep",
      state: "pr_opened",
      parentId: "inc-1",
      issueKey: "AX2",
      prUrl: "https://github.com/o/shop/pull/11",
      evidence: {
        investigate: {
          diagnosis: { cause: "sibling", files: ["src/routes/checkout.ts"], lines: [] },
          sonar: { status: "found", issueKey: "AX2", ruleKey: "typescript:S3981", file: "src/routes/checkout.ts", message: "m", createdDaysAgo: 12 }
        },
        fix_1: {},
        verify_1: {
          failsOnBase: { status: "not_checked", output: "no crash" },
          passesOnFix: { status: "not_checked", output: "no crash" },
          fullSuite: { status: "passed", output: "" },
          anticheat: []
        },
        pr_1: { number: 11 },
        gate_1: { qualityGate: { status: "passed", output: "OK" } }
      }
    });
    await ledger.create({
      id: "inc-1-sweep-2",
      kind: "sweep",
      state: "left_for_you",
      parentId: "inc-1",
      issueKey: "AX3",
      rejections: [{ step: "verify_1", reasons: ["anti-cheat (empty_catch): adds an empty catch"], at: "2026-12-21T02:00:00Z" }],
      evidence: {
        conclude: { outcome: "left_for_you", because: ["check 3 failed: full suite fails"] }
      }
    });

    await log.append({ event: "sedena.started", pid: 100 });
    await log.append({ event: "heartbeat", pid: 100 });
    await log.append({ event: "step.started", id: "inc-1-sweep-1", step: "fix_1", pid: 100 });
    await log.append({ event: "step.finished", id: "inc-1-sweep-1", step: "fix_1", pid: 100, skipped: null });
    await log.append({ event: "step.started", id: "inc-1-sweep-1", step: "pr_1", pid: 100 });
    await log.append({ event: "step.finished", id: "inc-1-sweep-1", step: "pr_1", pid: 100, skipped: null });
    await log.append({ event: "sedena.started", pid: 200 });
    await log.append({ event: "workflow.resumed", id: "inc-1-sweep-1", pid: 200, next: ["gate_1"] });
    await log.append({ event: "step.started", id: "inc-1-sweep-1", step: "gate_1", pid: 200 });
    await log.append({ event: "step.finished", id: "inc-1-sweep-1", step: "gate_1", pid: 200, skipped: null });

    await recordCost(runsDir, { who: "investigator", itemId: "inc-1", costUsd: 0.12 });
    await recordCost(runsDir, { who: "fixer", itemId: "inc-1-sweep-1", costUsd: 0.35 });

    const telegramCalls: Array<{ url: string; chatId: string; text: string }> = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { chat_id: string; text: string };
      telegramCalls.push({ url: String(input), chatId: body.chat_id, text: body.text });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), { status: 200 });
    }) as Fetch;

    const model = functionModel({
      id: "fake:reporter",
      respond: () => ({ content: "Quiet night with 1 fire put out and 1 prevented.", usage: { costUsd: 0.01 } })
    });
    const first = await generateReport(runsDir, {
      date: "2026-12-21",
      budgetUsd: 3,
      model,
      telegram: { botToken: "bot-tok", chatId: "12345", fetch: fakeFetch },
      now: () => new Date("2026-12-21T07:00:00Z")
    });

    expect(first.file).toBe(join(runsDir, "report-2026-12-21.md"));
    const reporterPrompt = JSON.stringify(model.requests.at(-1)?.messages);
    expect(reporterPrompt).not.toContain("spendUsd");
    expect(reporterPrompt).toContain("without stating a dollar spend");
    const md = readFileSync(first.file, "utf8");
    expect(md).toContain("Quiet night with 1 fire put out and 1 prevented.");
    expect(md).toContain("## ⚠️ What went wrong (5)");
    expect(md.indexOf("## ⚠️ What went wrong")).toBeLessThan(md.indexOf("## 🔥 Fires put out"));
    expect(md).toContain("**inc-1** (not_checked, https://github.com/o/shop/pull/10): SonarQube PR gate not checked (timed out)");
    expect(md).toContain("## 🔥 Fires put out (1)");
    expect(md).toContain("4 error(s)");
    expect(md).toContain("SonarQube flagged this line 12 day(s) before it broke");
    expect(md).toContain("SonarQube PR gate: not checked");
    expect(md).toContain("## 🛡️ Fires prevented (1 of 2 found)");
    expect(md).toContain("test fails on base: not checked");
    expect(md).toContain("## 🙋 Left for you (3)");
    expect(md).toContain("**inc-1** (incident, pr_opened, https://github.com/o/shop/pull/10): SonarQube PR gate not checked (timed out)");
    expect(md).toContain("**inc-1-sweep-1** (sweep, pr_opened, https://github.com/o/shop/pull/11): test fails on base not checked (no crash); passes on fix not checked (no crash)");
    expect(md).toContain("check 3 failed: full suite fails");
    expect(md).toContain("## 🕵️ Caught myself (1)");
    expect(md).toContain("anti-cheat (empty_catch)");
    expect(md).toContain("## 🔌 Restarts (1)");
    expect(md).toContain("<details><summary>Not repeated (");
    expect(md).toContain("pr_1 for inc-1-sweep-1 (PR #11 reused)");
    expect(md).toContain("## 💸 Cost and idle time");
    expect(md).toContain("$0.4800 / $3.00 budget");
    expect(md).toContain("reporter $0.0100");
    expect(md).toContain("## 👉 Needs you");
    expect(md).toContain("https://github.com/o/shop/pull/10");

    // Telegram received exactly one message; a second run does not send again.
    expect(first.telegram).toEqual({ status: "sent", messageId: 42 });
    const second = await generateReport(runsDir, {
      date: "2026-12-21",
      budgetUsd: 3,
      telegram: { botToken: "bot-tok", chatId: "12345", fetch: fakeFetch },
      now: () => new Date("2026-12-21T07:01:00Z")
    });
    expect(second.telegram.status).toBe("already_sent");
    expect(telegramCalls).toHaveLength(1);
    expect(telegramCalls[0]!.url).toBe("https://api.telegram.org/botbot-tok/sendMessage");
    expect(telegramCalls[0]!.text).toMatch(/^📜 ACTA DIURNA · 2026-12-21/);
    expect(telegramCalls[0]!.text).toContain("http://localhost:8787/report");

    // `sedena report` CLI produces the same layout from the test ledger and does not resend.
    const cliOut = execFileSync(process.execPath, ["src/cli.ts", "report", "--runs-dir", runsDir, "--date", "2026-12-21"], { encoding: "utf8" });
    expect(cliOut).toContain("## 🔥 Fires put out (1)");
    expect(cliOut).toContain("telegram: already_sent");

    // Without Telegram configured on a fresh date, status is not_checked.
    const cliFresh = execFileSync(process.execPath, ["src/cli.ts", "report", "--runs-dir", runsDir, "--date", "2026-12-22"], { encoding: "utf8" });
    expect(cliFresh).toContain("telegram: not_checked");
  });

  it("schedules the morning report once per day at 07:00 local time via Omega", async () => {
    const runsDir = tmpRuns();
    const before = new Date(2026, 11, 21, 6, 59, 0);
    const slot = nextDailySlot(before, 7, 0);
    expect(slot.getHours()).toBe(7);
    expect(slot.getDate()).toBe(21);

    const ran: string[] = [];
    const early = await checkMorningSchedule({ runsDir, nextTarget: slot, onDue: async (d) => void ran.push(d), now: () => before });
    expect(early.ran).toBe(false);

    const at7 = new Date(2026, 11, 21, 7, 0, 5);
    const due = await checkMorningSchedule({ runsDir, nextTarget: slot, onDue: async (d) => void ran.push(d), now: () => at7 });
    expect(due.ran).toBe(true);
    expect(ran).toEqual(["2026-12-21"]);
    expect(due.nextTarget.getDate()).toBe(22);

    // Calling again on the same day never fires twice.
    const sameDay = await checkMorningSchedule({ runsDir, nextTarget: slot, onDue: async (d) => void ran.push(d), now: () => new Date(2026, 11, 21, 7, 5, 0) });
    expect(sameDay.ran).toBe(false);
    expect(ran).toEqual(["2026-12-21"]);
  });

  it("counts merged PRs in firesPutOut and siblingsFixed and excludes stopped gaps from uptime", async () => {
    const runsDir = tmpRuns();
    let t = Date.parse("2026-12-21T01:00:00Z");
    const clock = () => new Date(t);
    const ledger = new Ledger(runsDir, clock);
    const log = new RunLog(runsDir, clock);

    await ledger.create({
      id: "inc-m",
      kind: "incident",
      state: "pr_merged",
      count: 3,
      prUrl: "https://github.com/o/shop/pull/10"
    });
    await ledger.create({
      id: "inc-m-sweep-1",
      kind: "sweep",
      state: "pr_merged",
      parentId: "inc-m",
      prUrl: "https://github.com/o/shop/pull/11"
    });
    await ledger.create({
      id: "inc-m-sweep-2",
      kind: "sweep",
      state: "pr_opened",
      parentId: "inc-m",
      prUrl: "https://github.com/o/shop/pull/12"
    });

    await log.append({ event: "sedena.started", pid: 1 });
    t += 60_000;
    await log.append({ event: "sedena.stopped", pid: 1 });
    t += 5 * 3_600_000;
    await log.append({ event: "sedena.started", pid: 2 });
    t += 120_000;
    await log.append({ event: "sedena.stopped", pid: 2 });

    const rep = await generateReport(runsDir, { date: "2026-12-21", now: clock });
    expect(rep.facts.firesPutOut).toHaveLength(1);
    expect(rep.facts.firesPrevented.found).toBe(2);
    expect(rep.facts.firesPrevented.fixed).toHaveLength(2);
    expect(rep.facts.leftForYou).toHaveLength(0);
    expect(rep.facts.needsYou.prsToApprove.map((p) => p.id)).toEqual(["inc-m-sweep-2"]);
    expect(rep.facts.uptimeMs).toBe(180_000);
  });

  it("reports a clean night and formats multi-day shift windows with dates", async () => {
    const runsDir = tmpRuns();
    let t = Date.parse("2026-12-21T11:59:00Z");
    const clock = () => new Date(t);
    const ledger = new Ledger(runsDir, clock);
    const log = new RunLog(runsDir, clock);

    await ledger.create({
      id: "inc-clean",
      kind: "incident",
      state: "pr_opened",
      count: 2,
      prUrl: "https://github.com/o/shop/pull/30",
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

    await log.append({ event: "sedena.started", pid: 1 });
    t = Date.parse("2026-12-22T16:02:00Z");
    await log.append({ event: "sedena.stopped", pid: 1 });

    const rep = await generateReport(runsDir, { date: "2026-12-21", now: clock });
    expect(rep.facts.shiftWindow).toBe("21 Dec 11:59 – 22 Dec 16:02 UTC");
    expect(rep.facts.notCheckedFixes).toEqual([]);
    expect(rep.facts.leftForYou).toEqual([]);
    expect(rep.markdown).toContain("## ⚠️ What went wrong (0)\n- Nothing went wrong.");
    expect(rep.markdown).toContain("## 🔥 Fires put out (1)");
    expect(rep.markdown).toContain("## 🙋 Left for you (0)\n- None.");
    expect(rep.markdown).toContain("- Shift window: 21 Dec 11:59 – 22 Dec 16:02 UTC");
  });

  it("counts resumed only for items open and unfinished at stop, and lists only their finished steps in notRepeated", async () => {
    const runsDir = tmpRuns();
    let t = Date.parse("2026-12-21T12:00:00Z");
    const clock = () => new Date(t);
    const ledger = new Ledger(runsDir, clock);
    const log = new RunLog(runsDir, clock);

    await ledger.create({
      id: "inc-done",
      kind: "incident",
      state: "pr_opened",
      prUrl: "https://github.com/o/shop/pull/1",
      evidence: { pr_1: { number: 1 } }
    });
    await ledger.create({
      id: "inc-halfway",
      kind: "incident",
      state: "pr_opened",
      prUrl: "https://github.com/o/shop/pull/2",
      evidence: { pr_1: { number: 2 } }
    });

    // Restart 1: nothing was opened before stop; inc-done runs and finishes AFTER restart 1.
    await log.append({ event: "sedena.started", pid: 10 });
    t = Date.parse("2026-12-21T12:02:34Z");
    await log.append({ event: "sedena.stopped", pid: 10 });
    t = Date.parse("2026-12-21T12:03:05Z");
    await log.append({ event: "sedena.started", pid: 20 });

    await log.append({ event: "incident.opened", id: "inc-done" });
    await log.append({ event: "workflow.started", id: "inc-done", pid: 20 });
    await log.append({ event: "step.started", id: "inc-done", step: "investigate", pid: 20 });
    await log.append({ event: "step.finished", id: "inc-done", step: "investigate", pid: 20, skipped: null });
    await log.append({ event: "workflow.finished", id: "inc-done", pid: 20, state: "pr_opened" });

    // inc-halfway starts before stop 2 and finishes investigate + fix_1, but is NOT finished when pid 20 stops.
    await log.append({ event: "incident.opened", id: "inc-halfway" });
    await log.append({ event: "workflow.started", id: "inc-halfway", pid: 20 });
    await log.append({ event: "step.started", id: "inc-halfway", step: "investigate", pid: 20 });
    await log.append({ event: "step.finished", id: "inc-halfway", step: "investigate", pid: 20, skipped: null });
    await log.append({ event: "step.started", id: "inc-halfway", step: "fix_1", pid: 20 });
    await log.append({ event: "step.finished", id: "inc-halfway", step: "fix_1", pid: 20, skipped: null });
    t = Date.parse("2026-12-21T18:02:08Z");
    await log.append({ event: "sedena.stopped", pid: 20 });

    // Restart 2: pid 30 resumes inc-halfway and finishes it; then Restart 3 has nothing in progress.
    t = Date.parse("2026-12-22T13:51:56Z");
    await log.append({ event: "sedena.started", pid: 30 });
    await log.append({ event: "workflow.resumed", id: "inc-halfway", pid: 30, next: ["verify_1"] });
    await log.append({ event: "step.started", id: "inc-halfway", step: "verify_1", pid: 30 });
    await log.append({ event: "step.finished", id: "inc-halfway", step: "verify_1", pid: 30, skipped: null });
    await log.append({ event: "workflow.finished", id: "inc-halfway", pid: 30, state: "pr_opened" });
    t = Date.parse("2026-12-22T13:52:16Z");
    await log.append({ event: "sedena.stopped", pid: 30 });
    t = Date.parse("2026-12-22T13:52:32Z");
    await log.append({ event: "sedena.started", pid: 40 });

    const rep = await generateReport(runsDir, { date: "2026-12-21", now: clock });
    expect(rep.facts.restarts).toHaveLength(3);
    expect(rep.facts.restarts[0]!.resumedItems).toEqual([]);
    expect(rep.facts.restarts[0]!.notRepeated).toEqual([]);
    expect(rep.facts.restarts[1]!.resumedItems).toEqual(["inc-halfway"]);
    expect(rep.facts.restarts[1]!.notRepeated).toEqual(["investigate for inc-halfway", "fix_1 for inc-halfway"]);
    expect(rep.facts.restarts[2]!.resumedItems).toEqual([]);
    expect(rep.facts.restarts[2]!.notRepeated).toEqual([]);

    expect(rep.markdown).toContain("Restart (21 Dec 12:02 to 12:03 UTC): nothing was in progress");
    expect(rep.markdown).toContain("Restart (21 Dec 18:02 to 22 Dec 13:51 UTC): 1 resumed");
    expect(rep.markdown).toContain("Restart (22 Dec 13:52 to 13:52 UTC): nothing was in progress");
    expect(rep.markdown).toContain("(0 resumed, 0 not repeated)");
    expect(rep.markdown).toContain("(1 resumed, 2 not repeated)");
    expect(rep.markdown).not.toContain("investigate for inc-done");
  });

  it("reconciles court.pr_merged events over stale pr_opened ledger items and uses plain words only for the no-original-issue reason", async () => {
    const runsDir = tmpRuns();
    const clock = () => new Date("2026-12-21T18:00:00Z");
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
      id: "inc-no-issue",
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
    await ledger.create({
      id: "inc-timeout",
      kind: "incident",
      state: "pr_opened",
      count: 1,
      prUrl: "https://github.com/o/shop/pull/16",
      evidence: {
        verify_1: {
          failsOnBase: { status: "passed", output: "" },
          passesOnFix: { status: "passed", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: []
        },
        gate_1: { qualityGate: { status: "not_checked", output: "timed out" } }
      }
    });

    await log.append({ event: "court.pr_merged", id: "inc-merged", prNumber: 7, url: "https://github.com/o/shop/pull/7" });
    await log.append({ event: "court.pr_merged", id: "inc-merged-sweep-1", prNumber: 8, url: "https://github.com/o/shop/pull/8" });

    const facts = await collectReportFacts(runsDir, { date: "2026-12-21", now: clock });
    expect(facts.firesPutOut.find((f) => f.id === "inc-merged")?.state).toBe("pr_merged");
    expect(facts.firesPrevented.fixed.find((s) => s.id === "inc-merged-sweep-1")?.state).toBe("pr_merged");
    expect(facts.needsYou.prsToApprove.map((p) => p.id)).toEqual(["inc-no-issue", "inc-timeout"]);

    const rep = await generateReport(runsDir, { date: "2026-12-21", now: clock });
    expect(rep.markdown).toContain(
      "**inc-no-issue** (not_checked, https://github.com/o/shop/pull/15): SonarQube's gate passed, but it had never flagged this line, so I could not prove the original problem is gone. I left it for you."
    );
    expect(rep.markdown).toContain("**inc-timeout** (not_checked, https://github.com/o/shop/pull/16): SonarQube PR gate not checked (timed out)");
    expect(rep.markdown).toContain("PR: https://github.com/o/shop/pull/7 (pr_merged)");
    expect(rep.markdown).toContain("PR: https://github.com/o/shop/pull/8 (pr_merged)");
    expect(rep.markdown).not.toContain("Approve PR for **inc-merged**");
    // Older runs without verify_n.review or reviewer cost entries must not say a review happened.
    expect(rep.markdown).not.toContain("review:");
    expect(rep.markdown).not.toContain("reviewer $");
  });

  it("shows the reviewer result and cost when present on new runs", async () => {
    const runsDir = tmpRuns();
    const clock = () => new Date("2026-12-23T07:00:00Z");
    const ledger = new Ledger(runsDir, clock);
    const log = new RunLog(runsDir, clock);

    await ledger.create({
      id: "inc-rev",
      kind: "incident",
      state: "pr_opened",
      count: 1,
      prUrl: "https://github.com/o/shop/pull/21",
      evidence: {
        verify_1: {
          failsOnBase: { status: "passed", output: "" },
          passesOnFix: { status: "passed", output: "" },
          fullSuite: { status: "passed", output: "" },
          anticheat: [],
          review: { status: "ok", reason: "real cause fixed", model: "google:gemini-2.5-flash", costUsd: 0.004 }
        },
        gate_1: { qualityGate: { status: "passed", output: "OK" } }
      }
    });
    await recordCost(runsDir, { who: "investigator", itemId: "inc-rev", costUsd: 0.01 });
    await recordCost(runsDir, { who: "fixer", itemId: "inc-rev", costUsd: 0.05 });
    await recordCost(runsDir, { who: "reviewer", itemId: "inc-rev", costUsd: 0.004 });
    await log.append({ event: "sedena.started", pid: 1 });
    await log.append({ event: "sedena.stopped", pid: 1 });

    const rep = await generateReport(runsDir, { date: "2026-12-23", now: clock });
    expect(rep.markdown).toContain("SonarQube PR gate: passed · review: ok");
    expect(rep.markdown).toContain("reviewer $0.0040");
  });
});
