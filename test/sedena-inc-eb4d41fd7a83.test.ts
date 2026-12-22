import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const origCwd = process.cwd();
const origArgv = [...process.argv];

describe("sedena-inc-eb4d41fd7a83", () => {
  afterEach(() => {
    process.chdir(origCwd);
    process.argv = [...origArgv];
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it("prints usage and exits cleanly when --help is passed", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "sedena-help-"));
    vi.resetModules();
    process.chdir(workDir);
    process.argv = ["node", "src/cli.ts", "--help"];
    process.exitCode = undefined;
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await expect(import("../src/cli.ts")).resolves.toBeDefined();
    expect(process.exitCode).toBeUndefined();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("usage: node src/cli.ts"));
  });
});
