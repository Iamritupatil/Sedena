/**
 * Verifies and prints the pull-the-plug result from the ledger, the run log, and the mock world's counts.
 *
 *     node scripts/pull-the-plug-report.ts --runs-dir <runs> [--world-dir <dir>]
 */
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { analyzeResume, formatResumeAnalysis } from "../src/resume/analyze.ts";

const { values } = parseArgs({ options: { "runs-dir": { type: "string", default: "runs" }, "world-dir": { type: "string" } } });
const runsDir = resolve(values["runs-dir"]);
const analysis = await analyzeResume(runsDir);
for (const line of formatResumeAnalysis(analysis)) console.log(line);

let ok = analysis.pass;
if (values["world-dir"]) {
  const worldDir = resolve(values["world-dir"]);
  const worldState = JSON.parse(await readFile(join(worldDir, "world-state.json"), "utf8")) as {
    pulls: Array<{ number: number; head: string; state: string }>;
  };
  const tirionRaw = await readFile(join(worldDir, "tirion-calls.jsonl"), "utf8").catch(() => "");
  const tirionCalls = tirionRaw.trim() ? tirionRaw.trim().split(/\r?\n/).map((l) => JSON.parse(l) as { mode: string; target?: string }) : [];
  const buildCalls = tirionCalls.filter((c) => c.mode === "build");
  const dupBuilds = buildCalls.length - new Set(buildCalls.map((c) => c.target)).size;
  const dupPrHeads = worldState.pulls.length - new Set(worldState.pulls.map((p) => p.head)).size;
  console.log(`world: PRs created=${worldState.pulls.length} (${worldState.pulls.map((p) => `#${p.number} ${p.head}`).join(", ")}), Tirion build calls=${buildCalls.length}, plan calls=${tirionCalls.length - buildCalls.length}`);
  if (dupBuilds > 0) {
    console.log(`  FAIL: Tirion ran ${dupBuilds} duplicate build(s)`);
    ok = false;
  }
  if (dupPrHeads > 0) {
    console.log(`  FAIL: ${dupPrHeads} duplicate PR(s) created on GitHub`);
    ok = false;
  }
}

if (!ok) process.exitCode = 1;
