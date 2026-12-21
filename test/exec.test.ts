import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { execOk, execProcess } from "../src/tools/exec.ts";

describe("execProcess", () => {
  it("ignores EPIPE on stdin when a child exits before draining input", async () => {
    const cwd = mkdtempSync(`${tmpdir()}/sedena-exec-`);
    const largeInput = "x".repeat(512 * 1024);
    const res = await execProcess(process.execPath, ["-e", "process.exit(0)"], { cwd, input: largeInput });
    expect(res.exitCode).toBe(0);
  });

  it("still propagates real spawn errors and non-zero exit stderr via execOk", async () => {
    const cwd = mkdtempSync(`${tmpdir()}/sedena-exec-err-`);
    await expect(execProcess("definitely-missing-sedena-binary-xyz", [], { cwd })).rejects.toThrow();
    await expect(execOk(execProcess, process.execPath, ["-e", "console.error('bad'); process.exit(2)"], { cwd })).rejects.toThrow(/exited 2: bad/);
  });
});
