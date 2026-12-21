/** A small process-runner interface, so tests can swap in a fake instead of starting real programs. */
import { spawn } from "node:child_process";

export interface ExecOptions {
  readonly cwd: string;
  /** Extra environment variables, merged over the current process environment. Undefined values remove inherited keys. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Text written to the program's stdin, which is then closed. */
  readonly input?: string;
}

export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type Exec = (command: string, args: readonly string[], options: ExecOptions) => Promise<ExecResult>;

/** Runs a program without a shell and collects its output. A program killed by a signal reports exit code 1. */
export const execProcess: Exec = (command, args, options) =>
  new Promise((resolve, reject) => {
    const env: Record<string, string | undefined> = { ...process.env, ...options.env };
    for (const [key, val] of Object.entries(env)) {
      if (val === undefined) delete env[key];
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => {
      resolve({ exitCode: code ?? 1, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
    child.stdin.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EPIPE" || err.code === "EOF" || err.code === "ERR_STREAM_DESTROYED") return;
      reject(err);
    });
    child.stdin.end(options.input ?? "");
  });

/** Runs a program and throws with its stderr unless it exits 0. Returns trimmed stdout. */
export async function execOk(exec: Exec, command: string, args: readonly string[], options: ExecOptions): Promise<string> {
  const result = await exec(command, args, options);
  if (result.exitCode !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited ${result.exitCode}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout.trim();
}
