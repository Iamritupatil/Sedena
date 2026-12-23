import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hasBudgetLeft, parseTirionCost, priceCall, recordCost, summarizeCosts } from "../src/cost/meter.ts";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";
import { Runner } from "../src/runner.ts";

const tmpRuns = () => join(mkdtempSync(join(tmpdir(), "sedena-cost-")), "runs");

describe("cost meter", () => {
  it("prices calls from reported USD or Omega's Gemini price table", () => {
    expect(priceCall({ model: "google:gemini-2.5-flash", usage: { inputTokens: 1_000_000, outputTokens: 100_000 } })).toEqual({
      usd: 0.55,
      source: "omega_price_table",
      inputTokens: 1_000_000,
      outputTokens: 100_000
    });
    expect(priceCall({ model: "gemini-2.5-flash", usage: { inputTokens: 500_000, outputTokens: 0 } })).toMatchObject({
      usd: 0.15,
      source: "omega_price_table"
    });
    expect(priceCall({ costUsd: 0.42, usage: { inputTokens: 10, outputTokens: 5 } })).toMatchObject({
      usd: 0.42,
      source: "reported"
    });
    expect(priceCall({ model: "google:gemini-4-hydrogen", usage: { inputTokens: 1_000_000, outputTokens: 100_000 } })).toEqual({
      usd: 2.25,
      source: "omega_price_table",
      inputTokens: 1_000_000,
      outputTokens: 100_000
    });
    expect(priceCall({ model: "gemini-4-hydrogen", usage: { inputTokens: 500_000, outputTokens: 0 } })).toMatchObject({
      usd: 0.75,
      source: "omega_price_table"
    });
    expect(priceCall({ model: "unknown:m" })).toEqual({ usd: 0, source: "unknown" });
  });

  it("extracts cost from Tirion output only when reported", () => {
    expect(parseTirionCost('{"total_cost_usd": 0.123}')).toBe(0.123);
    expect(parseTirionCost("summary: cost: $0.045")).toBe(0.045);
    expect(parseTirionCost("all tests pass")).toBeUndefined();
  });

  it("records costs to costs.jsonl and item.costUsd, and enforces NIGHT_BUDGET_USD", async () => {
    const runsDir = tmpRuns();
    const ledger = new Ledger(runsDir);
    const log = new RunLog(runsDir);
    await ledger.create({ id: "inc-1", kind: "incident", state: "open" });

    await recordCost(runsDir, { who: "investigator", itemId: "inc-1", model: "google:gemini-2.5-flash", usage: { inputTokens: 1_000_000, outputTokens: 400_000 } }, { ledger, log });
    await recordCost(runsDir, { who: "fixer", itemId: "inc-1", costUsd: 1.8 }, { ledger, log });
    await recordCost(runsDir, { who: "reviewer", itemId: "inc-1", costUsd: 0.02 }, { ledger, log });
    await recordCost(runsDir, { who: "reporter", costUsd: 0.05 }, { ledger, log });

    const summary = await summarizeCosts(runsDir);
    expect(summary.calls).toBe(4);
    expect(summary.totalUsd).toBeCloseTo(3.17, 5);
    expect(summary.byWho).toEqual({ investigator: 1.3, fixer: 1.8, reviewer: 0.02, reporter: 0.05 });
    expect((await ledger.get("inc-1"))?.costUsd).toBeCloseTo(3.12, 5);
    expect(await hasBudgetLeft(runsDir, 3)).toBe(false);
    expect(await hasBudgetLeft(runsDir, 5)).toBe(true);
  });

  it("stops new items in Runner once NIGHT_BUDGET_USD is reached", async () => {
    const runsDir = tmpRuns();
    const ledger = new Ledger(runsDir);
    const log = new RunLog(runsDir);
    await ledger.create({ id: "inc-1", kind: "incident", state: "open" });
    await ledger.create({ id: "inc-2", kind: "incident", state: "open" });
    await recordCost(runsDir, { who: "investigator", itemId: "inc-1", costUsd: 2.5 }, { ledger, log });

    const ran: string[] = [];
    const runner = new Runner({
      ledger,
      log,
      run: async (id) => {
        ran.push(id);
        await recordCost(runsDir, { who: "fixer", itemId: id, costUsd: 0.6 }, { ledger, log });
        return { status: "succeeded", state: "pr_opened" };
      },
      sweep: async () => [],
      budgetLeft: () => hasBudgetLeft(runsDir, 3),
      print: () => {}
    });

    runner.enqueue("inc-1");
    runner.enqueue("inc-2");
    await runner.idle();

    expect(ran).toEqual(["inc-1"]);
    expect((await ledger.get("inc-2"))?.state).toBe("waiting");
  });
});
