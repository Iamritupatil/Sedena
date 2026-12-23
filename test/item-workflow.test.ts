/**
 * The item workflow on a scratch repo: Omega runs and checkpoints the steps; the model, Tirion, the test runner,
 * GitHub and SonarQube are fakes. Git and the worktrees are real.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { functionModel } from "@future-agi/omega-core/testing";
import type { QualityGateStatus } from "../src/tools/sonar.ts";
import { omegaReviewer, type Reviewer } from "../src/verify/reviewer.ts";
import { omegaInvestigator, tirionInvestigator } from "../src/workflow/investigator.ts";
import { DONE_STATES, runItem, type ItemDeps } from "../src/workflow/item.ts";
import { DIAGNOSIS, ID, fakeGitHub, fakeSonar, fakeTests, fakeTirion, openIncident, setupShop, sonarIssue, useOmegaHome, type Behaviour } from "./helpers/fakes.ts";
import { git } from "./helpers/git-repo.ts";

beforeAll(useOmegaHome);

const model = functionModel({ id: "fake:investigator", respond: () => JSON.stringify(DIAGNOSIS) });
const investigator = omegaInvestigator(model);
const FAST_GATE = { timeoutMs: 50, intervalMs: 10, sleep: async () => undefined };

/** One incident, run with the given Tirion behaviours and fakes. */
async function run(behaviours: Behaviour[], extra: { gateStatus?: () => QualityGateStatus; sonarOff?: boolean; reviewer?: Reviewer } = {}) {
  const shop = setupShop();
  await openIncident(shop.ledger);
  const tirion = fakeTirion(behaviours);
  const testCalls: Array<{ dir: string; file?: string }> = [];
  const github = fakeGitHub();
  const sonar = fakeSonar({
    issues: [sonarIssue("AX1", "src/cart.ts", 2)],
    gate: extra.gateStatus ?? (() => "OK"),
    commitOf: (pr) => git(shop.repo, "rev-parse", github.branchOf.get(pr)!)
  });
  const deps: ItemDeps = {
    ledger: shop.ledger,
    log: shop.log,
    appDir: shop.appDir,
    investigator,
    ...(extra.reviewer ? { reviewer: extra.reviewer } : {}),
    github: github.gh,
    runTirion: tirion.run,
    runTests: fakeTests(testCalls),
    gate: FAST_GATE,
    ...(extra.sonarOff ? {} : { sonar: sonar.sonar })
  };
  const result = await runItem(ID, deps);
  const item = (await shop.ledger.get(ID))!;
  const log = readFileSync(shop.log.fileFor(new Date()), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { event: string; reasons?: string[] });
  return { ...shop, result, item, tirion, testCalls, github, log };
}

describe("item workflow: incident", () => {
  it("investigates, fixes in a worktree with linked node_modules, passes all four checks and opens one PR", async () => {
    const { repo, appDir, runsDir, result, item, tirion, testCalls, github } = await run(["fix"]);

    expect(result).toEqual({ status: "succeeded", state: "pr_opened" });
    expect(item.prUrl).toBe("https://github.com/o/shop/pull/1");
    expect(item.stepsDone).toEqual(["investigate", "fix_1", "verify_1", "pr_1", "gate_1", "fix_2", "verify_2", "pr_2", "gate_2", "conclude"]);
    expect(item.evidence["fix_2"]).toEqual({ skipped: "attempt 1 was not rejected" });

    // investigate: outside paths dropped; the SonarQube issue on those lines is matched with its rule.
    expect(item.evidence["investigate"]).toMatchObject({
      via: "omega",
      diagnosis: { files: ["src/cart.ts"], lines: [{ file: "src/cart.ts", start: 2, end: 3 }] },
      sonar: { status: "found", issueKey: "AX1", ruleKey: "typescript:S3981", file: "src/cart.ts", rule: { name: expect.any(String) } }
    });
    expect(JSON.stringify(model.requests.at(-1)!.messages)).toContain("   2    if (lines.length < 0) return 0;");

    // fix: worktree on sedena/<id>; Tirion ran in the app folder inside it; node_modules is linked.
    const fix = item.evidence["fix_1"] as { worktree: string; worktreeApp: string; branch: string; testFile: string; changedFiles: string[] };
    expect(fix.branch).toBe(`sedena/${ID}`);
    expect(fix.worktree).toBe(join(repo, "..", "repo-worktrees", `sedena-${ID}`));
    expect(tirion.cwds).toEqual([join(fix.worktree, "shop")]);
    expect(tirion.prompts[0]).toContain(`test/sedena-${ID}.test.ts`);
    expect(tirion.prompts[0]).toContain("rule typescript:S3981");
    expect(realpathSync(join(fix.worktreeApp, "node_modules"))).toBe(realpathSync(join(appDir, "node_modules")));
    expect(fix.changedFiles.sort()).toEqual(["src/cart.ts", `test/sedena-${ID}.test.ts`]);
    expect(git(fix.worktree, "status", "--porcelain")).toBe("");

    // verify: checks 1-3 passed, anti-cheat clean; check 4 passed from the PR analysis of the pushed commit.
    expect(item.evidence["verify_1"]).toMatchObject({ failsOnBase: { status: "passed" }, passesOnFix: { status: "passed" }, fullSuite: { status: "passed" }, anticheat: [], reasons: [] });
    expect(item.evidence["gate_1"]).toMatchObject({ qualityGate: { status: "passed" }, reasons: [] });
    expect(testCalls.map((c) => c.file ?? "(suite)")).toEqual([`test/sedena-${ID}.test.ts`, `test/sedena-${ID}.test.ts`, "(suite)"]);

    // PR: pushed, looked up by branch first, created once; the body is updated with check 4.
    expect(github.calls).toEqual([`push sedena/${ID}`, `find sedena/${ID}`, `create sedena/${ID}`, "update 1"]);
    expect(github.bodies.at(-1)).toContain("4. SonarQube quality gate passes and the issue is gone: passed");
    expect(github.bodies.at(-1)).toContain("Anti-cheat scan: clean");
    expect(existsSync(join(runsDir, "omega-workflow-runs.json"))).toBe(true);
    expect(DONE_STATES.has(item.state)).toBe(true);
  });

  it("investigates with Tirion in read-only plan mode when no model key is configured", async () => {
    const shop = setupShop();
    await openIncident(shop.ledger);
    const t = fakeTirion(["fix"]);
    const result = await runItem(ID, { ledger: shop.ledger, log: shop.log, appDir: shop.appDir, investigator: tirionInvestigator(t.run), github: fakeGitHub().gh, runTirion: t.run, runTests: fakeTests() });
    expect(result.state).toBe("pr_opened");
    expect(t.planPrompts[0]).toMatch(/^You are the Quaestor/);
    expect(t.planPrompts[0]).toContain("   2    if (lines.length < 0) return 0;");
    expect((await shop.ledger.get(ID))!.evidence["investigate"]).toMatchObject({ via: "tirion", diagnosis: { files: ["src/cart.ts"] } });
  });

  it("records check 4 as not_checked, never passed, when SonarQube is absent or never analyses the commit", async () => {
    const off = await run(["fix"], { sonarOff: true });
    expect(off.item.state).toBe("pr_opened");
    expect(off.item.evidence["gate_1"]).toMatchObject({ qualityGate: { status: "not_checked", output: "SonarQube is not configured" } });
    expect(off.item.evidence["investigate"]).toMatchObject({ sonar: { status: "not_checked" } });

    const shop = await run(["fix"], { gateStatus: () => "NONE" });
    expect(shop.item.evidence["gate_1"]).toMatchObject({ qualityGate: { status: "not_checked", output: expect.stringContaining("timed out") } });
  });

  it("updates the existing open PR instead of opening a second one", async () => {
    const shop = setupShop();
    await openIncident(shop.ledger);
    const gh = fakeGitHub({ number: 4, url: "https://github.com/o/shop/pull/4", state: "open" });
    await runItem(ID, { ledger: shop.ledger, log: shop.log, appDir: shop.appDir, investigator, github: gh.gh, runTirion: fakeTirion().run, runTests: fakeTests() });
    expect(gh.calls).toEqual([`push sedena/${ID}`, `find sedena/${ID}`, "update 4", "update 4"]);
    expect((await shop.ledger.get(ID))!.prUrl).toBe("https://github.com/o/shop/pull/4");
  });

  it("rejects a hand-made cheating fix (an empty catch), retries with the reasons, and records the rejection", async () => {
    const { item, tirion, github, log } = await run(["cheat", "fix"]);

    expect(item.state).toBe("pr_opened");
    expect(item.evidence["verify_1"]).toMatchObject({ failsOnBase: { status: "passed" }, passesOnFix: { status: "passed" }, fullSuite: { status: "passed" }, anticheat: [{ rule: "empty_catch" }] });
    expect(item.evidence["pr_1"]).toEqual({ skipped: "attempt 1 has no accepted fix" });
    expect(tirion.prompts).toHaveLength(2);
    expect(tirion.prompts[1]).toContain("Your previous attempt was rejected");
    expect(tirion.prompts[1]).toContain("anti-cheat (empty_catch): adds an empty or log-only catch in shop/src/cart.ts");
    expect(item.rejections).toEqual([{ step: "verify_1", reasons: ["anti-cheat (empty_catch): adds an empty or log-only catch in shop/src/cart.ts"], at: expect.any(String) }]);
    expect(log.filter((e) => e.event === "rejected")).toEqual([expect.objectContaining({ step: "verify_1", reasons: [expect.stringContaining("empty_catch")] })]);
    expect(github.calls).toEqual([`push sedena/${ID}`, `find sedena/${ID}`, `create sedena/${ID}`, "update 1"]);
    expect(github.bodies[0]).toContain("Attempt 1 was rejected");
  });

  it("leaves the item for you after two rejected attempts and opens no PR", async () => {
    const { item, github, log } = await run(["test-only", "touch-package"]);

    expect(item.state).toBe("left_for_you");
    expect(item.evidence["verify_1"]).toMatchObject({ failsOnBase: { status: "passed" }, passesOnFix: { status: "failed" }, fullSuite: { status: "failed" } });
    expect((item.evidence["verify_2"] as { reasons: string[] }).reasons).toEqual(["anti-cheat (outside_diagnosis): changes shop/package.json, a dependency or config file"]);
    expect(item.evidence["conclude"]).toMatchObject({ outcome: "left_for_you", attempt: 2, closedPr: null, because: [expect.stringContaining("package.json")] });
    expect(item.rejections?.map((r) => r.step)).toEqual(["verify_1", "verify_2"]);
    expect(github.calls).toEqual([]);
    expect(log.some((e) => e.event === "item.left_for_you")).toBe(true);
  });

  it("closes the PR when the quality gate fails on both attempts", async () => {
    const { item, github } = await run(["fix"], { gateStatus: () => "ERROR" });
    expect(item.state).toBe("left_for_you");
    expect(item.evidence["gate_1"]).toMatchObject({ qualityGate: { status: "failed" }, reasons: [expect.stringContaining("check 4 failed: quality gate ERROR")] });
    expect(item.evidence["gate_2"]).toMatchObject({ qualityGate: { status: "failed" } });
    expect(github.calls).toEqual([`push sedena/${ID}`, `find sedena/${ID}`, `create sedena/${ID}`, "update 1", `push sedena/${ID}`, `find sedena/${ID}`, "update 1", "update 1", "close 1"]);
  });

  it("counts a failing Tirion run as a rejected attempt", async () => {
    const { item } = await run([{ exit: 2 }, { exit: 2 }]);
    expect(item.state).toBe("left_for_you");
    expect(item.rejections?.map((r) => r.reasons[0])).toEqual([expect.stringContaining("Tirion exited 2"), expect.stringContaining("Tirion exited 2")]);
  });

  it("requires a reproducing test for an incident", async () => {
    const { item } = await run(["fix-no-test", "fix-no-test"]);
    expect(item.state).toBe("left_for_you");
    expect(item.evidence["verify_1"]).toMatchObject({ failsOnBase: { status: "not_checked" }, passesOnFix: { status: "not_checked" }, reasons: ["no reproducing test was written"] });
  });

  it("matches SonarQube issues indexed under the repository root app subfolder", async () => {
    const shop = setupShop();
    await openIncident(shop.ledger);
    const github = fakeGitHub();
    const sonar = fakeSonar({
      issues: [sonarIssue("AX-SUB", "shop/src/cart.ts", 2)],
      commitOf: (pr) => git(shop.repo, "rev-parse", github.branchOf.get(pr)!)
    });
    const result = await runItem(ID, {
      ledger: shop.ledger,
      log: shop.log,
      appDir: shop.appDir,
      investigator,
      sonar: sonar.sonar,
      github: github.gh,
      runTirion: fakeTirion(["fix"]).run,
      runTests: fakeTests(),
      gate: FAST_GATE
    });
    expect(result).toEqual({ status: "succeeded", state: "pr_opened" });
    expect((await shop.ledger.get(ID))!.evidence["investigate"]).toMatchObject({
      sonar: { status: "found", issueKey: "AX-SUB", file: "shop/src/cart.ts" }
    });
  });

  it("marks the item failed with the reason when a step breaks", async () => {
    const shop = setupShop();
    await openIncident(shop.ledger);
    const broken: ItemDeps["investigator"] = async () => {
      throw new Error("model provider failed: 401");
    };
    const result = await runItem(ID, { ledger: shop.ledger, log: shop.log, appDir: shop.appDir, investigator: broken, github: fakeGitHub().gh, runTirion: fakeTirion().run, runTests: fakeTests() });
    expect(result.status).not.toBe("succeeded");
    const item = (await shop.ledger.get(ID))!;
    expect(item.state).toBe("failed");
    expect(item.evidence["investigate_error"]).toContain("401");
  });

  it("saves an ok second-opinion review, records reviewer cost, and shows it in the PR body", async () => {
    const revModel = functionModel({
      id: "fake:reviewer",
      respond: () => ({
        content: JSON.stringify({ verdict: "ok", reason: "handles empty array directly", file: null, line: null, failingInput: null }),
        usage: { costUsd: 0.005 }
      })
    });
    const { runsDir, item, github } = await run(["fix"], { reviewer: omegaReviewer(revModel) });
    expect(item.state).toBe("pr_opened");
    expect(item.evidence["verify_1"]).toMatchObject({
      review: { status: "ok", reason: "handles empty array directly", model: "fake:reviewer", costUsd: 0.005 }
    });
    expect(github.bodies.at(-1)).toContain("Reviewer (second opinion): ok — handles empty array directly");
    const costs = readFileSync(join(runsDir, "costs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { who: string; usd: number });
    expect(costs.some((c) => c.who === "reviewer" && c.usd === 0.005)).toBe(true);
  });

  it("retries once when the reviewer objects with a changed line and concrete input, then accepts ok", async () => {
    let calls = 0;
    const revModel = functionModel({
      id: "fake:reviewer",
      respond: () => {
        calls++;
        return calls === 1
          ? JSON.stringify({
              verdict: "object",
              reason: "still fails for nullish input",
              file: "src/cart.ts",
              line: 2,
              failingInput: "null"
            })
          : JSON.stringify({ verdict: "ok", reason: "real cause fixed", file: null, line: null, failingInput: null });
      }
    });
    const { item, tirion, github } = await run(["fix", "fix"], { reviewer: omegaReviewer(revModel) });
    expect(calls).toBe(2);
    expect(item.state).toBe("pr_opened");
    expect(item.evidence["pr_1"]).toEqual({ skipped: "attempt 1 has no accepted fix" });
    expect(item.evidence["verify_1"]).toMatchObject({
      review: { status: "object", file: "src/cart.ts", line: 2, failingInput: "null" },
      reasons: ["reviewer objected (src/cart.ts:2, input null): still fails for nullish input"]
    });
    expect(tirion.prompts[1]).toContain("reviewer objected (src/cart.ts:2, input null): still fails for nullish input");
    expect(item.evidence["verify_2"]).toMatchObject({ review: { status: "ok" }, reasons: [] });
    expect(github.calls).toEqual([`push sedena/${ID}`, `find sedena/${ID}`, `create sedena/${ID}`, "update 1"]);
    expect(github.bodies.at(-1)).toContain("Attempt 1 was rejected:");
    expect(github.bodies.at(-1)).toContain("Reviewer (second opinion): ok — real cause fixed");
  });

  it("leaves the item for you when the reviewer objects on both attempts", async () => {
    const revModel = functionModel({
      id: "fake:reviewer",
      respond: () =>
        JSON.stringify({
          verdict: "object",
          reason: "still hides null array",
          file: "src/cart.ts",
          line: 2,
          failingInput: "null"
        })
    });
    const { item, github } = await run(["fix", "fix"], { reviewer: omegaReviewer(revModel) });
    expect(item.state).toBe("left_for_you");
    expect(item.rejections?.map((r) => r.step)).toEqual(["verify_1", "verify_2"]);
    expect(item.evidence["conclude"]).toMatchObject({
      outcome: "left_for_you",
      attempt: 2,
      because: ["reviewer objected (src/cart.ts:2, input null): still hides null array"]
    });
    expect(github.calls).toEqual([]);
  });

  it("treats weak objections, missing models, and reviewer errors as not_checked and never blocks", async () => {
    const weakModel = functionModel({
      id: "fake:weak",
      respond: () => JSON.stringify({ verdict: "object", reason: "maybe wrong", file: "src/cart.ts", line: 99, failingInput: "[]" })
    });
    const weak = await run(["fix"], { reviewer: omegaReviewer(weakModel) });
    expect(weak.item.state).toBe("pr_opened");
    expect(weak.item.evidence["verify_1"]).toMatchObject({ review: { status: "not_checked" }, reasons: [] });

    const noModel = await run(["fix"]);
    expect(noModel.item.state).toBe("pr_opened");
    expect(noModel.item.evidence["verify_1"]).toMatchObject({ review: { status: "not_checked", reason: "no model configured" } });

    const errModel = functionModel({
      id: "fake:err",
      respond: () => {
        throw new Error("timeout");
      }
    });
    const errored = await run(["fix"], { reviewer: omegaReviewer(errModel) });
    expect(errored.item.state).toBe("pr_opened");
    expect(errored.item.evidence["verify_1"]).toMatchObject({ review: { status: "not_checked", reason: expect.stringContaining("timeout") } });
  });

  it("keeps a failed check failed even when the reviewer would say ok", async () => {
    let calls = 0;
    const okReviewer: Reviewer = async () => {
      calls++;
      return { status: "ok", reason: "looks fine", model: "fake:reviewer", usage: null };
    };
    // Failed anti-cheat / test check: reviewer is not called and attempt stays rejected.
    const failedLocal = await run(["cheat", "test-only"], { reviewer: okReviewer });
    expect(calls).toBe(0);
    expect(failedLocal.item.state).toBe("left_for_you");
    expect(failedLocal.item.evidence["verify_1"]).toMatchObject({ review: { status: "not_checked" } });

    // Failed Check 4 (SonarQube gate): reviewer ok on verify_1 does not override gate failure.
    const failedGate = await run(["fix"], { reviewer: okReviewer, gateStatus: () => "ERROR" });
    expect(failedGate.item.state).toBe("left_for_you");
    expect(failedGate.item.evidence["verify_1"]).toMatchObject({ review: { status: "ok" } });
    expect(failedGate.item.evidence["gate_1"]).toMatchObject({ qualityGate: { status: "failed" } });
  });
});
