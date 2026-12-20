/** Runs the shop's Vitest suite, or one test file, in a given folder, with the shop's own installed Vitest. */
import { join } from "node:path";
import { execProcess, type Exec } from "./exec.ts";

export interface TestRun {
  readonly passed: boolean;
  readonly exitCode: number;
  /** stdout then stderr. */
  readonly output: string;
}

export async function runTests(dir: string, testFile?: string, exec: Exec = execProcess): Promise<TestRun> {
  const vitest = join(dir, "node_modules", "vitest", "vitest.mjs");
  const args = [vitest, "run", ...(testFile ? [testFile] : [])];
  const result = await exec(process.execPath, args, {
    cwd: dir,
    env: { NO_COLOR: "1", FORCE_COLOR: "0", CI: "1", SEDENA_INGEST_URL: undefined }
  });
  const output = [result.stdout, result.stderr].filter((s) => s.trim() !== "").join("\n");
  return { passed: result.exitCode === 0, exitCode: result.exitCode, output };
}
