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
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelUsage } from "@future-agi/omega-core";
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
  /** Optional path to write Tirion's result JSON (used to read cost and token usage). */
  readonly resultFile?: string;
}

export interface TirionResult {
  readonly exitCode: number;
  /** `git diff --binary` of every change against the starting commit; empty when nothing changed. */
  readonly diff: string;
  /** Tirion's answer (stdout). */
  readonly output: string;
  readonly durationMs: number;
  readonly costUsd?: number;
  readonly usage?: ModelUsage;
}

export interface TirionDeps {
  readonly exec?: Exec;
  readonly now?: () => number;
  /** Tirion executable; default `tirion` from PATH, or TIRION_BIN. */
  readonly bin?: string;
}

export function tirionArgs(options: Pick<RunTirionOptions, "cwd" | "model" | "providerProfile" | "mode" | "resultFile">): string[] {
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
    ...(options.resultFile ? ["--result-file", options.resultFile] : []),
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

async function readTirionResult(file: string): Promise<{ costUsd?: number; usage?: ModelUsage }> {
  let parsed: { usage?: { turn?: Record<string, unknown> } };
  try {
    parsed = JSON.parse(await readFile(file, "utf8")) as { usage?: { turn?: Record<string, unknown> } };
  } catch {
    return {};
  }
  const turn = parsed?.usage?.turn;
  if (!turn || typeof turn !== "object") return {};
  const micros = turn["estimated_usd_micros"];
  const costUsd = typeof micros === "number" && Number.isFinite(micros) && micros >= 0 ? micros / 1_000_000 : undefined;
  const num = (k: string) => {
    const v = turn[k];
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
  };
  const inputTokens = num("input_tokens");
  const outputTokens = num("output_tokens");
  const reasoningTokens = num("reasoning_output_tokens");
  const cacheReadInputTokens = num("cached_input_tokens");
  const usage: ModelUsage | undefined =
    inputTokens !== undefined || outputTokens !== undefined
      ? {
          ...(inputTokens !== undefined ? { inputTokens } : {}),
          ...(outputTokens !== undefined ? { outputTokens } : {}),
          ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
          ...(cacheReadInputTokens !== undefined ? { cacheReadInputTokens } : {})
        }
      : undefined;
  return { ...(costUsd !== undefined ? { costUsd } : {}), ...(usage ? { usage } : {}) };
}

export async function runTirion(options: RunTirionOptions, deps: TirionDeps = {}): Promise<TirionResult> {
  const exec = deps.exec ?? execProcess;
  const now = deps.now ?? Date.now;
  const bin = deps.bin ?? process.env["TIRION_BIN"] ?? "tirion";

  const startCommit = await execOk(exec, "git", ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: options.cwd });
  const resultDir = await mkdtemp(join(tmpdir(), "sedena-tirion-"));
  const resultFile = options.resultFile ?? join(resultDir, "result.json");
  try {
    const started = now();
    const rawArgs = tirionArgs({ ...options, resultFile });
    const [command, args] = /\.[cm]?[jt]s$/i.test(bin) ? [process.execPath, [bin, ...rawArgs]] : [bin, rawArgs];
    const run = await exec(command, args, {
      cwd: options.cwd,
      input: options.prompt,
      env: { SEDENA_INGEST_URL: undefined }
    });
    const durationMs = now() - started;
    const diff = await diffSince(exec, options.cwd, startCommit);
    const meta = await readTirionResult(resultFile);
    return {
      exitCode: run.exitCode,
      diff,
      output: run.stdout,
      durationMs,
      ...(meta.costUsd !== undefined ? { costUsd: meta.costUsd } : {}),
      ...(meta.usage ? { usage: meta.usage } : {})
    };
  } finally {
    await rm(resultDir, { recursive: true, force: true });
  }
}
