import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { execProcess, type Exec, type ExecOptions } from "../src/tools/exec.ts";
import { runTests } from "../src/tools/tests.ts";

describe("runTests", () => {
  it("runs the folder's own Vitest on one file and reports pass with output", async () => {
    const calls: Array<{ command: string; args: readonly string[]; cwd: string; env?: ExecOptions["env"] }> = [];
    const exec: Exec = async (command, args, options) => {
      calls.push({ command, args, cwd: options.cwd, env: options.env });
      return { exitCode: 0, stdout: "1 passed", stderr: "" };
    };
    const result = await runTests("/shop", "test/a.test.ts", exec);
    expect(result).toEqual({ passed: true, exitCode: 0, output: "1 passed" });
    expect(calls[0]).toEqual({
      command: process.execPath,
      args: [join("/shop", "node_modules", "vitest", "vitest.mjs"), "run", "test/a.test.ts"],
      cwd: "/shop",
      env: { NO_COLOR: "1", FORCE_COLOR: "0", CI: "1", SEDENA_INGEST_URL: undefined }
    });
  });

  it("strips undefined env keys in execProcess so test runs do not report to SEDENA_INGEST_URL", async () => {
    const prev = process.env["SEDENA_INGEST_URL"];
    process.env["SEDENA_INGEST_URL"] = "http://localhost:8787";
    try {
      const res = await execProcess(process.execPath, ["-e", "process.stdout.write(String(process.env.SEDENA_INGEST_URL))"], {
        cwd: ".",
        env: { SEDENA_INGEST_URL: undefined }
      });
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toBe("undefined");
    } finally {
      if (prev === undefined) delete process.env["SEDENA_INGEST_URL"];
      else process.env["SEDENA_INGEST_URL"] = prev;
    }
  });

  it("runs the whole suite without a file and reports a failure", async () => {
    const exec: Exec = async (_c, args) => ({ exitCode: 1, stdout: `ran ${args.length}`, stderr: "1 failed" });
    expect(await runTests("/shop", undefined, exec)).toEqual({ passed: false, exitCode: 1, output: "ran 2\n1 failed" });
  });
});
