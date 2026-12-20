import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { execProcess, type Exec, type ExecOptions } from "../src/tools/exec.ts";
import { diffSince, runTirion, tirionArgs } from "../src/tools/tirion.ts";
import { git, scratchRepo } from "./helpers/git-repo.ts";

interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: ExecOptions;
}

/** Real git, fake Tirion: the fake "edits" the repo the way an agent would. */
function fakeTirion(edit: (cwd: string) => void, exitCode = 0): { exec: Exec; calls: Call[] } {
  const calls: Call[] = [];
  const exec: Exec = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === "git") return execProcess(command, args, options);
    edit(options.cwd);
    return { exitCode, stdout: "done", stderr: "" };
  };
  return { exec, calls };
}

const clock = (...times: number[]) => () => times.shift() ?? 0;

describe("tirionArgs", () => {
  it("runs headless in cwd, reads the prompt from stdin, and picks the provider and model", () => {
    expect(tirionArgs({ cwd: "/w", model: "gemini-2.5-flash", providerProfile: "google" })).toEqual([
      "--cd", "/w", "--prompt", "-", "--mode", "build", "--access", "workspace", "--quiet",
      "--build-provider-profile", "google", "--build-base-model", "gemini-2.5-flash"
    ]);
    expect(tirionArgs({ cwd: "/w", model: "google:gemini-2.5-flash" })).toEqual([
      "--cd", "/w", "--prompt", "-", "--mode", "build", "--access", "workspace", "--quiet",
      "--build-provider-profile", "google", "--build-base-model", "gemini-2.5-flash"
    ]);
  });

  it("leaves the model to Tirion's default when none is given", () => {
    expect(tirionArgs({ cwd: "/w" })).not.toContain("--build-base-model");
  });

  it("runs read-only plan mode on request, where the Build model flag does not apply", () => {
    expect(tirionArgs({ cwd: "/w", mode: "plan", model: "m" })).toEqual(["--cd", "/w", "--prompt", "-", "--mode", "plan", "--access", "workspace", "--quiet"]);
  });
});

describe("runTirion", () => {
  it("passes the prompt on stdin and returns exit code, diff and duration", async () => {
    const repo = scratchRepo();
    const { exec, calls } = fakeTirion((cwd) => writeFileSync(join(cwd, "add.ts"), "export const add = (a: number, b: number) => a + b;\n"));

    const result = await runTirion({ cwd: repo, prompt: "add a function add(a, b)", model: "m1" }, { exec, now: clock(1_000, 4_500), bin: "tirion" });

    const tirionCall = calls.find((c) => c.command === "tirion");
    expect(tirionCall?.options.input).toBe("add a function add(a, b)");
    expect(tirionCall?.options.cwd).toBe(repo);
    expect(tirionCall?.args).toContain("m1");
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe("done");
    expect(result.durationMs).toBe(3_500);
    expect(result.diff).toContain("+++ b/add.ts");
    expect(result.diff).toContain("+export const add");
  });

  it("returns a non-zero exit code together with whatever diff was left", async () => {
    const repo = scratchRepo();
    const { exec } = fakeTirion((cwd) => writeFileSync(join(cwd, "README.md"), "changed\n"), 143);
    const result = await runTirion({ cwd: repo, prompt: "x" }, { exec, bin: "tirion" });
    expect(result.exitCode).toBe(143);
    expect(result.diff).toContain("-hello");
    expect(result.diff).toContain("+changed");
  });

  it("returns an empty diff when nothing changed", async () => {
    const repo = scratchRepo();
    const { exec } = fakeTirion(() => {});
    expect((await runTirion({ cwd: repo, prompt: "x" }, { exec, bin: "tirion" })).diff).toBe("");
  });

  it("clears SEDENA_INGEST_URL and reads cost and usage from --result-file when written", async () => {
    const repo = scratchRepo();
    const calls: Call[] = [];
    const exec: Exec = async (command, args, options) => {
      calls.push({ command, args, options });
      if (command === "git") return execProcess(command, args, options);
      const rfIdx = args.indexOf("--result-file");
      expect(rfIdx).toBeGreaterThan(-1);
      writeFileSync(
        args[rfIdx + 1]!,
        JSON.stringify({
          usage: {
            turn: {
              input_tokens: 2000,
              output_tokens: 300,
              reasoning_output_tokens: 100,
              cached_input_tokens: 500,
              estimated_usd_micros: 12345
            }
          }
        })
      );
      return { exitCode: 0, stdout: "done", stderr: "" };
    };
    const result = await runTirion({ cwd: repo, prompt: "x" }, { exec, bin: "tirion" });
    const tirionCall = calls.find((c) => c.command === "tirion");
    expect(tirionCall?.options.env).toEqual({ SEDENA_INGEST_URL: undefined });
    expect(result.costUsd).toBe(0.012345);
    expect(result.usage).toEqual({ inputTokens: 2000, outputTokens: 300, reasoningTokens: 100, cacheReadInputTokens: 500 });
  });

  it("refuses a directory that is not a git repository, before starting Tirion", async () => {
    const { exec, calls } = fakeTirion(() => {});
    const notRepo = join(scratchRepo(), "..");
    await expect(runTirion({ cwd: notRepo, prompt: "x" }, { exec, bin: "tirion" })).rejects.toThrow(/git rev-parse/);
    expect(calls.some((c) => c.command === "tirion")).toBe(false);
  });
});

describe("diffSince", () => {
  it("includes commits made during the run and untracked files, and leaves the real index alone", async () => {
    const repo = scratchRepo();
    const start = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "README.md"), "hello again\n");
    git(repo, "commit", "-q", "-am", "agent commit");
    writeFileSync(join(repo, "new.txt"), "untracked\n");
    const indexBefore = readFileSync(join(repo, ".git", "index"));

    const diff = await diffSince(execProcess, repo, start);

    expect(diff).toContain("+hello again");
    expect(diff).toContain("+++ b/new.txt");
    expect(readFileSync(join(repo, ".git", "index"))).toEqual(indexBefore);
    expect(git(repo, "status", "--porcelain")).toBe("?? new.txt");
  });
});
