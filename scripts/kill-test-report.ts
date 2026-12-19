/**
 * Prints which spike steps were skipped, resumed or run after a kill test, and exits 1 unless it passed.
 *
 *     node scripts/kill-test-report.ts --runs-dir runs --killed-pid 1234
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { analyzeKillTest } from "../src/spike/kill-report.ts";
import { progressLogFile, spikeLogFile } from "../src/spike/workflow.ts";

const { values } = parseArgs({ options: { "runs-dir": { type: "string", default: "runs" }, "killed-pid": { type: "string" } } });
const killedPid = Number(values["killed-pid"]);
if (!Number.isSafeInteger(killedPid)) throw new Error("--killed-pid is required");
const runsDir = values["runs-dir"];

const read = (file: string) => readFile(file, "utf8").catch(() => "");
const report = analyzeKillTest(await read(progressLogFile(runsDir)), await read(spikeLogFile(runsDir)), killedPid);

console.log(`kill-test: killed pid ${killedPid}`);
for (const s of report.steps) {
  console.log(`kill-test: step ${s.step}: ${s.outcome} (started by [${s.startedBy.join(", ")}], done by [${s.doneBy.join(", ")}])`);
}
for (const failure of report.failures) console.log(`kill-test: FAIL ${failure}`);
console.log(report.pass ? "kill-test: PASS - steps 1-2 never ran twice, step 3 resumed, steps 4-5 ran once" : "kill-test: FAILED");
if (!report.pass) process.exitCode = 1;
