import { describe, expect, it } from "vitest";
import { analyzeKillTest } from "../src/spike/kill-report.ts";

const started = (pairs: Array<[number, number]>) => pairs.map(([step, pid]) => `step ${step} started pid=${pid} at=t`).join("\n");
const done = (pairs: Array<[number, number]>) => pairs.map(([step, pid]) => `step ${step} done pid=${pid} at=t`).join("\n");

describe("analyzeKillTest", () => {
  it("passes when steps 1-2 are skipped, step 3 resumes and steps 4-5 run once", () => {
    const report = analyzeKillTest(
      started([[1, 10], [2, 10], [3, 10], [3, 20], [4, 20], [5, 20]]),
      done([[1, 10], [2, 10], [3, 20], [4, 20], [5, 20]]),
      10
    );
    expect(report.failures).toEqual([]);
    expect(report.pass).toBe(true);
    expect(report.steps.map((s) => s.outcome)).toEqual([
      "finished before the kill, skipped on resume",
      "finished before the kill, skipped on resume",
      "in flight at the kill, resumed",
      "ran once after the resume",
      "ran once after the resume"
    ]);
  });

  it("fails when the restart ran everything again from scratch", () => {
    const report = analyzeKillTest(
      started([[1, 10], [2, 10], [3, 10], [1, 20], [2, 20], [3, 20], [4, 20], [5, 20]]),
      done([[1, 10], [2, 10], [1, 20], [2, 20], [3, 20], [4, 20], [5, 20]]),
      10
    );
    expect(report.pass).toBe(false);
    expect(report.failures.join("\n")).toMatch(/step 1: expected "finished before the kill/);
  });

  it("fails when the kill landed after step 3 finished", () => {
    const report = analyzeKillTest(started([[1, 10], [2, 10], [3, 10], [4, 20], [5, 20]]), done([[1, 10], [2, 10], [3, 10], [4, 20], [5, 20]]), 10);
    expect(report.pass).toBe(false);
  });

  it("fails on empty logs: a test that did not run never passes", () => {
    expect(analyzeKillTest("", "", 10).pass).toBe(false);
  });
});
