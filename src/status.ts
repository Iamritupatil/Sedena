/** Formats `sedena status`: uptime, heartbeats, items by state, spend versus budget, and the item list. */
import { collectReportFacts } from "./report/reporter.ts";

const fmtDuration = (ms: number) => {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
};

export async function formatStatus(runsDir: string, budgetUsd: number): Promise<string> {
  const [facts, { Ledger }, { readRunLog }] = await Promise.all([
    collectReportFacts(runsDir, { budgetUsd }),
    import("./ledger/ledger.ts"),
    import("./resume/analyze.ts")
  ]);
  const items = await new Ledger(runsDir).list();
  const entries = await readRunLog(runsDir);
  const lastBeat = [...entries].reverse().find((e) => e.event === "heartbeat")?.at;

  const byState = new Map<string, number>();
  for (const item of items) byState.set(item.state, (byState.get(item.state) ?? 0) + 1);
  const stateSummary = [...byState.entries()].map(([s, n]) => `${s}=${n}`).join(", ") || "none";

  const lines: string[] = [
    `sedena status: ${items.length} item(s) in ${runsDir}`,
    `  uptime:     ${fmtDuration(facts.uptimeMs)} (active ${fmtDuration(facts.activeMs)}, idle ${fmtDuration(facts.idleMs)})`,
    `  heartbeats: ${facts.heartbeats}${lastBeat ? ` (last ${lastBeat})` : ""}`,
    `  by state:   ${stateSummary}`,
    `  spend:      $${facts.cost.totalUsd.toFixed(4)} / $${budgetUsd.toFixed(2)} budget (${facts.cost.calls} call(s))`
  ];
  for (const item of items) {
    lines.push(
      [item.id.padEnd(24), item.kind.padEnd(9), item.state.padEnd(14), `x${item.count ?? 1}`.padEnd(6), `steps: ${item.stepsDone.join(",") || "-"}`.padEnd(40), item.updatedAt, item.prUrl ?? ""].join(" ").trimEnd()
    );
    if (item.error) lines.push(`    ${item.error.type}: ${item.error.message}`);
  }
  return lines.join("\n");
}
