import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { functionModel } from "@future-agi/omega-core/testing";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";
import { analyzeResume, formatResumeAnalysis } from "../src/resume/analyze.ts";
import { Runner } from "../src/runner.ts";
import { queueSiblings } from "../src/sweep/sweeper.ts";
import { omegaInvestigator } from "../src/workflow/investigator.ts";
import { DONE_STATES, runItem, type ItemDeps } from "../src/workflow/item.ts";
import { DIAGNOSIS, ID, fakeGitHub, fakeSonar, fakeTests, fakeTirion, openIncident, setupShop, sonarIssue, useOmegaHome } from "./helpers/fakes.ts";
import { git } from "./helpers/git-repo.ts";

beforeAll(useOmegaHome);

const investigator = omegaInvestigator(functionModel({ id: "fake:m", respond: () => JSON.stringify(DIAGNOSIS) }));
const FAST_GATE = { timeoutMs: 50, intervalMs: 10, sleep: async () => undefined };

describe("resume & idempotency", () => {
  it("resumes an interrupted workflow from Omega's last checkpoint without repeating finished steps or duplicating PRs", async () => {
    const shop = setupShop();
    await openIncident(shop.ledger);
    const gh = fakeGitHub();
    const tirion = fakeTirion(["fix"]);
    const sonar = fakeSonar({ issues: [sonarIssue("AX1", "src/cart.ts", 2)], commitOf: (pr) => git(shop.repo, "rev-parse", gh.branchOf.get(pr)!) });

    // Simulate a kill during gate_1: createPR in pr_1 already ran on GitHub, OR pr_1 finished and gate_1 was interrupted.
    let failGate = true;
    const crashingDeps: ItemDeps = {
      ledger: shop.ledger,
      log: shop.log,
      appDir: shop.appDir,
      investigator,
      sonar: {
        ...sonar.sonar,
        pullRequestAnalysis: async (pr: number) => {
          if (failGate) throw new Error("simulated crash");
          return sonar.sonar.pullRequestAnalysis(pr);
        }
      } as ItemDeps["sonar"],
      github: gh.gh,
      runTirion: tirion.run,
      runTests: fakeTests(),
      gate: { timeoutMs: 0, intervalMs: 10, sleep: async () => undefined }
    };
    // First run completes investigate -> fix_1 -> verify_1 -> pr_1 -> gate_1 (not_checked because error) -> fix_2 skipped -> conclude.
    // To simulate a hard process kill right after pr_1 BEFORE gate_1 starts: throw inside pullRequestAnalysis if thrown before stepDone,
    // or test direct step crash inside openPr after createPullRequest!
    // Let's test a hard abort inside gate_1's sonar call by interrupting via a custom gate sleep that throws a process-abort error?
    // Wait: step() catches errors and marks failed; an actual SIGKILL leaves Omega status === "running" and state === "opening_pr" or "checking_gate"!
    // We simulate that exact crash by throwing an Error from a wrapper around createPullRequest right after the PR is created,
    // OR let's run pr_1 where updatePullRequestBody isn't reached — wait: better, test BOTH:
    // 1. A real Omega-checkpointed run interrupted at gate_1, then resumed.
    const abortAfterPr: ItemDeps["github"] = {
      ...gh.gh,
      createPullRequest: async (input) => {
        const pr = await gh.gh.createPullRequest(input);
        // Simulate process dying right after GitHub created the PR, before the ledger saved pr_1!
        throw new Error("SIGKILL_SIM");
      }
    };
    const deps1: ItemDeps = { ...crashingDeps, github: abortAfterPr, sonar: sonar.sonar, gate: FAST_GATE };
    await expect(runItem(ID, deps1)).resolves.toMatchObject({ state: "failed" });
    // Even if the ledger was left unfinished at opening_pr (the real SIGKILL case), findPullRequest reuses PR #1:
    await shop.ledger.update(ID, (i) => ({ state: "opening_pr", evidence: { ...i.evidence, pr_1_error: undefined } }));
    const deps2: ItemDeps = { ...deps1, github: gh.gh };
    const resumed = await runItem(ID, deps2);

    expect(resumed).toEqual({ status: "succeeded", state: "pr_opened" });
    // Tirion ran ONCE (fix_1 was already in stepsDone and never ran again); PR #1 was reused (update 1, never create a second PR).
    expect(tirion.prompts).toHaveLength(1);
    expect(gh.calls.filter((c) => c.startsWith("create"))).toEqual([`create sedena/${ID}`]);
    expect(gh.calls).toContain("update 1");
    expect((await shop.ledger.get(ID))!.prUrl).toBe("https://github.com/o/shop/pull/1");
  });

  it("sweeps missing siblings on restart when a crash happened right after pr_opened", async () => {
    const shop = setupShop();
    await openIncident(shop.ledger);
    const gh = fakeGitHub();
    const sonar = fakeSonar({
      issues: [sonarIssue("AX1", "src/cart.ts", 2), sonarIssue("AX2", "src/checkout.ts", 2)],
      commitOf: (pr) => git(shop.repo, "rev-parse", gh.branchOf.get(pr)!)
    });
    await shop.ledger.update(ID, () => ({
      state: "pr_opened",
      prUrl: "https://github.com/o/shop/pull/1",
      evidence: { investigate: { diagnosis: DIAGNOSIS, sonar: { status: "found", issueKey: "AX1", ruleKey: "typescript:S3981", file: "src/cart.ts", message: "m", createdDaysAgo: 1 } } }
    }));

    const tirion = fakeTirion(["fix"]);
    const deps: ItemDeps = { ledger: shop.ledger, log: shop.log, appDir: shop.appDir, investigator, sonar: sonar.sonar, github: gh.gh, runTirion: tirion.run, runTests: fakeTests(), gate: FAST_GATE };
    const runner = new Runner({
      ledger: shop.ledger,
      log: shop.log,
      run: (id) => runItem(id, deps),
      sweep: (incidentId) => queueSiblings(incidentId, { ledger: shop.ledger, log: shop.log, sonar: sonar.sonar }),
      budgetLeft: () => true,
      print: () => {}
    });

    for (const item of await shop.ledger.list()) {
      if (item.kind === "incident" && item.state === "pr_opened" && !item.evidence["swept"]) await runner.sweepIncident(item.id);
      else if (!DONE_STATES.has(item.state)) runner.enqueue(item.id);
    }
    await runner.idle();

    expect((await shop.ledger.get(`${ID}-sweep-1`))!.state).toBe("pr_opened");
    expect(tirion.prompts).toHaveLength(1);
    expect(tirion.prompts[0]).toContain("src/checkout.ts");
  });

  it("analyzes a killed-and-resumed run log and catches any repeated step or duplicate PR", async () => {
    const runsDir = join(mkdtempSync(join(tmpdir(), "sedena-resume-")), "runs");
    const ledger = new Ledger(runsDir);
    const log = new RunLog(runsDir, () => new Date("2026-12-20T22:00:00Z"));

    await ledger.create({ id: "inc-1", kind: "incident", state: "pr_opened", evidence: { pr_1: { number: 1, url: "u1" } } });
    await ledger.create({ id: "inc-1-sweep-1", kind: "sweep", state: "pr_opened", parentId: "inc-1", evidence: { pr_1: { number: 2, url: "u2" } } });
    await ledger.create({ id: "inc-1-sweep-2", kind: "sweep", state: "pr_opened", parentId: "inc-1", evidence: { pr_1: { number: 3, url: "u3" } } });

    await log.append({ event: "sedena.started", pid: 100 });
    await log.append({ event: "step.started", id: "inc-1", step: "investigate", pid: 100 });
    await log.append({ event: "step.finished", id: "inc-1", step: "investigate", pid: 100, skipped: null });
    await log.append({ event: "pr.opened", id: "inc-1", url: "u1" });
    await log.append({ event: "workflow.finished", id: "inc-1", pid: 100, state: "pr_opened" });
    await log.append({ event: "step.started", id: "inc-1-sweep-1", step: "fix_1", pid: 100 });
    await log.append({ event: "step.finished", id: "inc-1-sweep-1", step: "fix_1", pid: 100, skipped: null });
    await log.append({ event: "pr.opened", id: "inc-1-sweep-1", url: "u2" });
    await log.append({ event: "workflow.finished", id: "inc-1-sweep-1", pid: 100, state: "pr_opened" });
    await log.append({ event: "step.started", id: "inc-1-sweep-2", step: "fix_1", pid: 100 });
    await log.append({ event: "step.finished", id: "inc-1-sweep-2", step: "fix_1", pid: 100, skipped: null });
    await log.append({ event: "step.started", id: "inc-1-sweep-2", step: "verify_1", pid: 100 });
    await log.append({ event: "step.finished", id: "inc-1-sweep-2", step: "verify_1", pid: 100, skipped: null });
    await log.append({ event: "step.started", id: "inc-1-sweep-2", step: "pr_1", pid: 100 });
    await log.append({ event: "pr.opened", id: "inc-1-sweep-2", url: "u3" });
    await log.append({ event: "step.finished", id: "inc-1-sweep-2", step: "pr_1", pid: 100, skipped: null });
    await log.append({ event: "step.started", id: "inc-1-sweep-2", step: "gate_1", pid: 100 });

    await log.append({ event: "sedena.started", pid: 200 });
    await log.append({ event: "workflow.resumed", id: "inc-1-sweep-2", pid: 200, next: ["gate_1"] });
    await log.append({ event: "step.started", id: "inc-1-sweep-2", step: "gate_1", pid: 200 });
    await log.append({ event: "step.finished", id: "inc-1-sweep-2", step: "gate_1", pid: 200, skipped: null });
    await log.append({ event: "workflow.finished", id: "inc-1-sweep-2", pid: 200, state: "pr_opened" });

    const ok = await analyzeResume(runsDir);
    expect(ok.pass).toBe(true);
    expect(ok.items.find((i) => i.id === "inc-1")?.verdict).toBe("skipped_done");
    expect(ok.items.find((i) => i.id === "inc-1-sweep-1")?.verdict).toBe("skipped_done");
    expect(ok.items.find((i) => i.id === "inc-1-sweep-2")).toMatchObject({
      verdict: "resumed",
      resumedAt: "gate_1",
      notRepeated: ["fix_1 for inc-1-sweep-2: not re-run", "verify_1 for inc-1-sweep-2: not re-run", "pr_1 for inc-1-sweep-2: not re-run, PR #3 reused"]
    });
    expect(formatResumeAnalysis(ok).join("\n")).toContain("PR #3 reused");

    // A repeated finished step or duplicate PR fails the analysis:
    await log.append({ event: "step.started", id: "inc-1-sweep-2", step: "fix_1", pid: 200 });
    await log.append({ event: "pr.opened", id: "inc-1-sweep-2", url: "u3-dup" });
    const bad = await analyzeResume(runsDir);
    expect(bad.pass).toBe(false);
    expect(bad.failures).toEqual([
      "inc-1-sweep-2 repeated finished step(s): fix_1",
      "duplicate PRs: inc-1-sweep-2 opened 2 PRs"
    ]);
  });
});
