/**
 * Cost meter (src/cost/meter.ts): prices every model call using Omega's built-in price table (or provider-reported
 * USD), appends entries to runs/costs.jsonl, updates item.costUsd in the ledger, and checks NIGHT_BUDGET_USD.
 */
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { accrueSpend, modelListPrice, ZERO_SPEND, type ModelUsage } from "@future-agi/omega-core";
import type { Ledger, RunLog } from "../ledger/ledger.ts";
import { resolveRootDir, resolveWithin } from "../safety/paths.ts";

export type CostActor = "investigator" | "fixer" | "reviewer" | "reporter";

export interface CostEntry {
  readonly at: string;
  readonly who: CostActor;
  readonly itemId?: string;
  readonly model?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly usd: number;
  readonly source: "reported" | "omega_price_table" | "unknown";
}

export interface CostSummary {
  readonly totalUsd: number;
  readonly byWho: Record<CostActor, number>;
  readonly calls: number;
  readonly entries: readonly CostEntry[];
}

export const costsFile = (runsDir: string) => resolveWithin(resolveRootDir(runsDir), "costs.jsonl");

/** Extracts a USD cost if a Tirion stdout snippet reports one; otherwise undefined. */
export function parseTirionCost(output: string): number | undefined {
  const jsonMatch = /"(?:total_)?cost(?:_usd|Usd)"\s*:\s*([0-9]+(?:\.[0-9]+)?)/.exec(output);
  if (jsonMatch) return Number(jsonMatch[1]);
  const textMatch = /\bcost\s*[:=]\s*\$([0-9]+(?:\.[0-9]+)?)/i.exec(output);
  if (textMatch) return Number(textMatch[1]);
  return undefined;
}

interface ModelPrice {
  readonly inputPerMillionUsd: number;
  readonly outputPerMillionUsd: number;
  readonly cacheReadPerMillionUsd?: number;
}

const EXTRA_MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  "google:gemini-4-hydrogen": { inputPerMillionUsd: 1.5, outputPerMillionUsd: 7.5, cacheReadPerMillionUsd: 0.15 }
};

/** Prices a call from reported USD, else Omega's list price table. Returns 0 with source "unknown" when unpriced. */
export function priceCall(input: { readonly model?: string; readonly usage?: Partial<ModelUsage> | null; readonly costUsd?: number }): {
  readonly usd: number;
  readonly source: CostEntry["source"];
  readonly inputTokens?: number;
  readonly outputTokens?: number;
} {
  const usage = input.usage ?? undefined;
  const reported = input.costUsd ?? usage?.costUsd ?? usage?.providerReportedCost;
  const inputTokens = usage?.inputTokens;
  const outputTokens = usage?.outputTokens !== undefined || usage?.reasoningTokens !== undefined ? (usage?.outputTokens ?? 0) + (usage?.reasoningTokens ?? 0) : undefined;

  if (typeof reported === "number" && Number.isFinite(reported) && reported >= 0) {
    return { usd: reported, source: "reported", ...(inputTokens !== undefined ? { inputTokens } : {}), ...(outputTokens !== undefined ? { outputTokens } : {}) };
  }
  if (usage && input.model) {
    const candidates = input.model.includes(":") ? [input.model] : [input.model, `google:${input.model}`];
    const matchedId = candidates.find((id) => modelListPrice(id) !== undefined);
    if (matchedId) {
      const spend = accrueSpend(ZERO_SPEND, usage, matchedId);
      return { usd: spend.usd, source: "omega_price_table", ...(inputTokens !== undefined ? { inputTokens } : {}), ...(outputTokens !== undefined ? { outputTokens } : {}) };
    }
    const extraId = candidates.find((id) => EXTRA_MODEL_PRICES[id] !== undefined);
    if (extraId) {
      const price = EXTRA_MODEL_PRICES[extraId]!;
      const cached = Math.min(inputTokens ?? 0, usage.cacheReadInputTokens ?? 0);
      const uncached = Math.max(0, (inputTokens ?? 0) - cached);
      const usd =
        (uncached * price.inputPerMillionUsd +
          cached * (price.cacheReadPerMillionUsd ?? price.inputPerMillionUsd) +
          (outputTokens ?? 0) * price.outputPerMillionUsd) /
        1_000_000;
      return { usd, source: "omega_price_table", ...(inputTokens !== undefined ? { inputTokens } : {}), ...(outputTokens !== undefined ? { outputTokens } : {}) };
    }
  }
  return { usd: 0, source: "unknown", ...(inputTokens !== undefined ? { inputTokens } : {}), ...(outputTokens !== undefined ? { outputTokens } : {}) };
}

export async function recordCost(
  runsDir: string,
  input: { readonly who: CostActor; readonly itemId?: string; readonly model?: string; readonly usage?: Partial<ModelUsage> | null; readonly costUsd?: number },
  deps: { readonly ledger?: Ledger; readonly log?: RunLog; readonly now?: () => Date } = {}
): Promise<CostEntry> {
  const priced = priceCall(input);
  const entry: CostEntry = {
    at: (deps.now?.() ?? new Date()).toISOString(),
    who: input.who,
    ...(input.itemId ? { itemId: input.itemId } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(priced.inputTokens !== undefined ? { inputTokens: priced.inputTokens } : {}),
    ...(priced.outputTokens !== undefined ? { outputTokens: priced.outputTokens } : {}),
    usd: Number(priced.usd.toFixed(6)),
    source: priced.source
  };
  const safeRunsDir = resolveRootDir(runsDir);
  await mkdir(safeRunsDir, { recursive: true });
  await appendFile(resolveWithin(safeRunsDir, "costs.jsonl"), `${JSON.stringify(entry)}\n`);
  if (input.itemId && deps.ledger) {
    await deps.ledger.update(input.itemId, (item) => ({ costUsd: Number(((item.costUsd ?? 0) + entry.usd).toFixed(6)) })).catch(() => undefined);
  }
  if (deps.log) {
    await deps.log.append({ event: "cost.recorded", who: entry.who, ...(entry.itemId ? { id: entry.itemId } : {}), usd: entry.usd, source: entry.source });
  }
  return entry;
}

export async function summarizeCosts(runsDir: string): Promise<CostSummary> {
  let raw = "";
  try {
    raw = await readFile(costsFile(runsDir), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const entries: CostEntry[] = [];
  const byWho: Record<CostActor, number> = { investigator: 0, fixer: 0, reviewer: 0, reporter: 0 };
  let totalUsd = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line) as CostEntry;
    entries.push(entry);
    totalUsd += entry.usd;
    byWho[entry.who] = (byWho[entry.who] ?? 0) + entry.usd;
  }
  return {
    totalUsd: Number(totalUsd.toFixed(6)),
    byWho: {
      investigator: Number(byWho.investigator.toFixed(6)),
      fixer: Number(byWho.fixer.toFixed(6)),
      reviewer: Number(byWho.reviewer.toFixed(6)),
      reporter: Number(byWho.reporter.toFixed(6))
    },
    calls: entries.length,
    entries
  };
}

export async function hasBudgetLeft(runsDir: string, budgetUsd: number): Promise<boolean> {
  const { totalUsd } = await summarizeCosts(runsDir);
  return totalUsd < budgetUsd;
}
