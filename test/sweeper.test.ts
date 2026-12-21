/** The Sweeper against a fake SonarQube with a fixed issue list; siblings go through the real item workflow. */
import { beforeAll, describe, expect, it } from "vitest";
import { functionModel } from "@future-agi/omega-core/testing";
import { Runner } from "../src/runner.ts";
import { queueSiblings } from "../src/sweep/sweeper.ts";
import type { SonarClient } from "../src/tools/sonar.ts";
import { omegaInvestigator } from "../src/workflow/investigator.ts";
import { runItem, type ItemDeps } from "../src/workflow/item.ts";
import { DIAGNOSIS, ID, fakeGitHub, fakeSonar, fakeTests, fakeTirion, openIncident, setupShop, sonarIssue, useOmegaHome, type Behaviour } from "./helpers/fakes.ts";
import { git } from "./helpers/git-repo.ts";

beforeAll(useOmegaHome);

const ISSUES = [sonarIssue("AX1", "src/cart.ts", 2), sonarIssue("AX2", "src/checkout.ts", 2), sonarIssue("AX3", "src/refunds.ts", 2)];
const investigator = omegaInvestigator(functionModel({ id: "fake:m", respond: () => JSON.stringify(DIAGNOSIS) }));

function world(behaviours: Behaviour[], budget: () => boolean = () => true) {
  const shop = setupShop();
  const github = fakeGitHub();
  const sonar = fakeSonar({ issues: ISSUES, commitOf: (pr) => git(shop.repo, "rev-parse", github.branchOf.get(pr)!) });
  const tirion = fakeTirion(behaviours);
  const deps: ItemDeps = {
    ledger: shop.ledger,
    log: shop.log,
    appDir: shop.appDir,
    investigator,
    sonar: sonar.sonar,
    github: github.gh,
    runTirion: tirion.run,
    runTests: fakeTests(),
    gate: { timeoutMs: 50, intervalMs: 10, sleep: async () => undefined }
  };
  const runner = new Runner({
    ledger: shop.ledger,
    log: shop.log,
    run: (id) => runItem(id, deps),
    sweep: (incidentId) => queueSiblings(incidentId, { ledger: shop.ledger, log: shop.log, sonar: sonar.sonar }),
    budgetLeft: budget,
    print: () => {}
  });
  return { ...shop, github, sonar, tirion, deps, runner };
}

describe("queueSiblings", () => {
  it("queues one sweep item per other open issue of the rule, skipping the incident's own and known issues", async () => {
    const w = world(["fix"]);
    await openIncident(w.ledger);
    await w.ledger.update(ID, () => ({ state: "pr_opened", evidence: { investigate: { diagnosis: DIAGNOSIS, sonar: { status: "found", issueKey: "AX1", ruleKey: "typescript:S3981", file: "src/cart.ts", message: "m", createdDaysAgo: 3 } } } }));
    await w.ledger.create({ id: `${ID}-sweep-1`, kind: "sweep", state: "pr_opened", parentId: ID, issueKey: "AX3" });

    const ids = await queueSiblings(ID, { ledger: w.ledger, log: w.log, sonar: w.sonar.sonar, now: () => new Date("2026-12-20T08:00:00Z") });

    expect(ids).toEqual([`${ID}-sweep-2`]);
    expect(await w.ledger.get(`${ID}-sweep-2`)).toMatchObject({
      kind: "sweep",
      state: "queued",
      parentId: ID,
      issueKey: "AX2",
      evidence: {
        investigate: {
          diagnosis: { files: ["src/checkout.ts"], lines: [{ file: "src/checkout.ts", start: 2, end: 2 }] },
          sonar: { status: "found", issueKey: "AX2", ruleKey: "typescript:S3981", file: "src/checkout.ts", createdDaysAgo: 10 }
        }
      }
    });
    expect(await queueSiblings(ID, { ledger: w.ledger, log: w.log, sonar: w.sonar.sonar })).toEqual([]);
  });

  it("strips the repo appPath prefix when SonarQube indexes from the repo root and skips issues outside it", async () => {
    const w = world(["fix"]);
    await openIncident(w.ledger);
    await w.ledger.update(ID, () => ({
      state: "pr_opened",
      evidence: { investigate: { diagnosis: DIAGNOSIS, sonar: { status: "found", issueKey: "AX1", ruleKey: "typescript:S3981", file: "shop/src/cart.ts", message: "m", createdDaysAgo: 1 } } }
    }));
    const sonar = fakeSonar({
      issues: [
        sonarIssue("AX1", "shop/src/cart.ts", 2),
        sonarIssue("AX2", "shop/src/checkout.ts", 2),
        sonarIssue("AX-OTHER", "scripts/helper.ts", 5)
      ]
    });

    const ids = await queueSiblings(ID, { ledger: w.ledger, log: w.log, sonar: sonar.sonar, appPath: "shop" });

    expect(ids).toEqual([`${ID}-sweep-1`]);
    expect(await w.ledger.get(`${ID}-sweep-1`)).toMatchObject({
      issueKey: "AX2",
      evidence: {
        investigate: {
          diagnosis: { files: ["src/checkout.ts"], lines: [{ file: "src/checkout.ts", start: 2, end: 2 }] },
          sonar: { status: "found", issueKey: "AX2", file: "shop/src/checkout.ts" }
        }
      }
    });

    const idsLong = await queueSiblings(ID, { ledger: w.ledger, log: w.log, sonar: sonar.sonar, appPath: `shop${"/".repeat(20_000)}` });
    expect(idsLong).toEqual([]);
  });

  it("queues nothing for an incident that did not pass, had no rule key, or when SonarQube is missing or failing", async () => {
    const w = world(["fix"]);
    await openIncident(w.ledger);
    const sonar = w.sonar.sonar;
    expect(await queueSiblings(ID, { ledger: w.ledger, log: w.log, sonar })).toEqual([]);
    await w.ledger.update(ID, () => ({ state: "pr_opened", evidence: { investigate: { diagnosis: DIAGNOSIS, sonar: { status: "not_checked", reason: "no issue" } } } }));
    expect(await queueSiblings(ID, { ledger: w.ledger, log: w.log, sonar })).toEqual([]);
    await w.ledger.update(ID, () => ({ evidence: { investigate: { diagnosis: DIAGNOSIS, sonar: { status: "found", issueKey: "AX1", ruleKey: "r", file: "src/cart.ts", message: "m", createdDaysAgo: 0 } } } }));
    expect(await queueSiblings(ID, { ledger: w.ledger, log: w.log })).toEqual([]);
    const failing = { issuesByRule: async () => Promise.reject(new Error("answered 503")) } as unknown as SonarClient;
    expect(await queueSiblings(ID, { ledger: w.ledger, log: w.log, sonar: failing })).toEqual([]);
    expect(w.sonar.calls).toEqual([]);
  });
});

describe("Sweeper end to end", () => {
  it("a passed incident queues its siblings; each goes through the Fixer and the Verifier into its own PR or left_for_you", async () => {
    // Incident: fixed. Sweep 1: fixed without a test (checks 1-2 not_checked). Sweep 2: cheats twice.
    const w = world(["fix", "fix-no-test", "cheat", "cheat"]);
    await openIncident(w.ledger);
    w.runner.enqueue(ID);
    await w.runner.idle();

    expect((await w.ledger.get(ID))!.state).toBe("pr_opened");
    const one = (await w.ledger.get(`${ID}-sweep-1`))!;
    const two = (await w.ledger.get(`${ID}-sweep-2`))!;
    expect([one.issueKey, two.issueKey]).toEqual(["AX2", "AX3"]);

    expect(one.state).toBe("pr_opened");
    expect(one.stepsDone[0]).toBe("fix_1");
    expect(one.evidence["fix_1"]).toMatchObject({ branch: `sedena/${ID}-sweep-1` });
    expect(one.evidence["verify_1"]).toMatchObject({
      failsOnBase: { status: "not_checked", output: expect.stringContaining("No test can show this case") },
      passesOnFix: { status: "not_checked" },
      fullSuite: { status: "passed" },
      reasons: []
    });
    expect(one.evidence["gate_1"]).toMatchObject({ qualityGate: { status: "passed" } });
    expect(w.tirion.prompts[1]).toContain("It has not crashed here yet");
    expect(w.tirion.prompts[1]).toContain(`incident ${ID}`);
    expect(w.tirion.prompts[1]).toContain("Diagnosed files: src/checkout.ts");

    expect(two.state).toBe("left_for_you");
    expect(two.rejections?.map((r) => r.step)).toEqual(["verify_1", "verify_2"]);

    expect(w.github.calls.filter((c) => c.startsWith("create"))).toEqual([`create sedena/${ID}`, `create sedena/${ID}-sweep-1`]);
    expect(w.github.bodies.some((b) => b.includes(`sweep item \`${ID}-sweep-1\``))).toBe(true);
  });

  it("leaves sweep items waiting when the night's budget is used up", async () => {
    let calls = 0;
    const w = world(["fix"], () => ++calls <= 2);
    await openIncident(w.ledger);
    w.runner.enqueue(ID);
    await w.runner.idle();

    expect((await w.ledger.get(`${ID}-sweep-1`))!.state).toBe("pr_opened");
    expect((await w.ledger.get(`${ID}-sweep-2`))!).toMatchObject({ state: "waiting", stepsDone: [] });
    expect(w.tirion.prompts).toHaveLength(2);
  });
});
