/**
 * The real thing with short steps: a child process runs the Omega workflow, is killed with SIGKILL during step 3,
 * and a second process resumes it from the checkpoint Omega's file run store saved.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { analyzeKillTest } from "../src/spike/kill-report.ts";
import { progressLogFile, spikeLogFile } from "../src/spike/workflow.ts";

const STEP_MS = 400;
const readOr = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

function startSpike(runsDir: string, omegaHome: string): ChildProcess & { output: Promise<{ code: number | null; stdout: string }> } {
  const child = spawn(process.execPath, ["src/spike/run.ts", "--runs-dir", runsDir, "--step-ms", String(STEP_MS)], {
    env: { ...process.env, OMEGA_HOME: omegaHome, NODE_NO_WARNINGS: "1" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stdout = "";
  child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
  const output = new Promise<{ code: number | null; stdout: string }>((resolve) => child.once("close", (code) => resolve({ code, stdout })));
  return Object.assign(child, { output });
}

describe("spike workflow on Omega checkpoints", () => {
  it("survives SIGKILL during step 3: steps 1-2 never run twice, step 3 resumes, steps 4-5 run once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sedena-spike-"));
    const runsDir = join(dir, "runs");
    const omegaHome = join(dir, "omega-home");

    const first = startSpike(runsDir, omegaHome);
    const deadline = Date.now() + 20_000;
    while (!readOr(progressLogFile(runsDir)).includes("step 3 started")) {
      if (Date.now() > deadline) throw new Error("step 3 never started");
      await sleep(20);
    }
    await sleep(STEP_MS / 2);
    first.kill("SIGKILL");
    const killed = await first.output;
    expect(killed.code).not.toBe(0);
    expect(readOr(spikeLogFile(runsDir))).not.toContain("step 3 done");

    const second = await startSpike(runsDir, omegaHome).output;
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("resumed from Omega checkpoint");
    expect(second.stdout).toContain("next [step3]");
    expect(second.stdout).toContain("skipped (finished before this process): step1, step2");
    expect(second.stdout).toContain("ran in this process: step3, step4, step5");

    const report = analyzeKillTest(readOr(progressLogFile(runsDir)), readOr(spikeLogFile(runsDir)), first.pid!);
    expect(report.failures).toEqual([]);
  });

  it("a run that was not interrupted starts fresh and runs all five steps", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sedena-spike-"));
    const result = await startSpike(join(dir, "runs"), join(dir, "omega-home")).output;
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("started fresh");
    expect(result.stdout).toContain("ran in this process: step1, step2, step3, step4, step5");
  });
});
