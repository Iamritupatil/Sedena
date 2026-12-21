/**
 * Runs (or resumes) the spike workflow and prints what happened.
 *
 *     node src/spike/run.ts [--runs-dir runs] [--step-ms 5000]
 *
 * Run it again after the process was killed and it continues from the last checkpoint Omega saved.
 */
import { parseArgs } from "node:util";
import { resolveRootDir } from "../safety/paths.ts";
import { DEFAULT_STEP_MS, runSpike } from "./workflow.ts";

const { values } = parseArgs({
  options: {
    "runs-dir": { type: "string", default: "runs" },
    "step-ms": { type: "string", default: String(DEFAULT_STEP_MS) }
  }
});

const runsDir = resolveRootDir(values["runs-dir"]);
const stepMs = Number(values["step-ms"]);
if (!Number.isFinite(stepMs) || stepMs < 0) throw new Error(`--step-ms must be a number of milliseconds, got ${values["step-ms"]}`);

console.log(`spike: pid ${process.pid}, runs dir ${runsDir}, ${stepMs} ms per step`);
const { resumedFrom, skipped, ran, output } = await runSpike({ runsDir, stepMs });

if (resumedFrom) {
  console.log(`spike: resumed from Omega checkpoint ${resumedFrom.checkpointId} (superstep ${resumedFrom.superstep}, next [${resumedFrom.nextNodeIds.join(", ")}])`);
} else {
  console.log("spike: no interrupted run on the thread, started fresh");
}
console.log(`spike: skipped (finished before this process): ${skipped.join(", ") || "none"}`);
console.log(`spike: ran in this process: ${ran.join(", ") || "none"}`);
console.log(`spike: workflow ${output.status} (run ${output.id})`);
if (output.status !== "succeeded") process.exitCode = 1;
