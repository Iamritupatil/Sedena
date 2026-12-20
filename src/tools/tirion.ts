/**
 * Runs Tirion headless in a directory and returns its exit code, the diff it left and how long it took.
 *
 * The command (prompt on stdin, so length and quoting never matter):
 *
 *     tirion --cd <cwd> --prompt - --mode build|plan --access workspace --quiet [--build-provider-profile <provider>] [--build-base-model <model>]
 *
 * Plan mode is read-only: the Investigator uses it to get an answer (stdout) without edits.
 *
 * The diff is everything that changed against the commit HEAD pointed at before the run, untracked files included.
 * It is built in a throwaway git index, so the worktree's own index is never touched.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execOk, execProcess, type Exec } from "./exec.ts";

export interface RunTirionOptions {
  readonly cwd: string;
  readonly prompt: string;
  /** Model for the Build role, passed as --build-base-model (build mode only). Absent: Tirion's configured default. */
  readonly model?: string;
  /** Saved provider profile for Build, passed as --build-provider-profile (build mode only). */
  readonly providerProfile?: string;
  /** "build" (default) edits files; "plan" is read-only and only answers. */
  readonly mode?: "build" | "plan";
}

export interface TirionResult {
  readonly exitCode: number;
  /** `git diff --binary` of every change against the starting commit; empty when nothing changed. */
  readonly diff: string;
  /** Tirion's answer (stdout). */
  readonly output: string;
  readonly durationMs: number;
}

export interface TirionDeps {
  readonly exec?: Exec;
  readonly now?: () => number;
  /** Tirion executable; default `tirion` from PATH, or TIRION_BIN. */
  readonly bin?: string;
}

export function tirionArgs(options: Pick<RunTirionOptions, "cwd" | "model" | "providerProfile" | "mode">): string[] {
  const mode = options.mode ?? "build";
  let providerProfile = options.providerProfile;
  let model = options.model;
  if (model && /^(?:google|gemini):/i.test(model)) {
    providerProfile ??= "google";
    model = model.slice(model.indexOf(":") + 1);
  }
  return [
    "--cd", options.cwd,
    "--prompt", "-",
    "--mode", mode,
    "--access", "workspace",
    "--quiet",
    ...(providerProfile && mode === "build" ? ["--build-provider-profile", providerProfile] : []),
    ...(model && mode === "build" ? ["--build-base-model", model] : [])
  ];
}

/** Diff of the working tree (tracked and untracked) against `fromCommit`, built in a temporary index. */
export async function diffSince(exec: Exec, cwd: string, fromCommit: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sedena-diff-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    await execOk(exec, "git", ["read-tree", fromCommit], { cwd, env });
    await execOk(exec, "git", ["add", "--all"], { cwd, env });
    const result = await exec("git", ["diff", "--cached", "--binary", fromCommit], { cwd, env });
    if (result.exitCode !== 0) throw new Error(`git diff exited ${result.exitCode}: ${result.stderr.trim()}`);
    return result.stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function runTirion(options: RunTirionOptions, deps: TirionDeps = {}): Promise<TirionResult> {
  const exec = deps.exec ?? execProcess;
  const now = deps.now ?? Date.now;
  const bin = deps.bin ?? process.env["TIRION_BIN"] ?? "tirion";

  const startCommit = await execOk(exec, "git", ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: options.cwd });
  const started = now();
  const rawArgs = tirionArgs(options);
  const [command, args] = /\.[cm]?[jt]s$/i.test(bin) ? [process.execPath, [bin, ...rawArgs]] : [bin, rawArgs];
  const run = await exec(command, args, { cwd: options.cwd, input: options.prompt });
  const durationMs = now() - started;
  const diff = await diffSince(exec, options.cwd, startCommit);
  return { exitCode: run.exitCode, diff, output: run.stdout, durationMs };
}
