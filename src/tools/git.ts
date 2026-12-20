/** Git helpers for workers: one worktree per branch, safe to call again. */
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { execOk, execProcess, type Exec } from "./exec.ts";


export interface WorktreeResult {
  readonly path: string;
  readonly branch: string;
  /** The commit the branch was created at or reset to. */
  readonly base: string;
  /** True when the worktree was added, false when an existing one was reset. */
  readonly created: boolean;
}

interface WorktreeEntry {
  readonly path: string;
  readonly branch?: string;
}

const samePath = (a: string, b: string) =>
  process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

function parseWorktreeList(porcelain: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  for (const block of porcelain.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const path = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    const ref = lines.find((l) => l.startsWith("branch "))?.slice("branch ".length);
    if (path) entries.push({ path, ...(ref ? { branch: ref.replace(/^refs\/heads\//, "") } : {}) });
  }
  return entries;
}

/**
 * Creates a git worktree on a new branch at the repository's HEAD, in `<repo>-worktrees/<branch>` next to the
 * repository, or resets it if it already exists, so running twice is safe. Reset means: the branch points at
 * HEAD again, tracked changes are discarded and untracked files are removed (ignored files are kept).
 */
export async function resetWorktree(repoDir: string, branch: string, exec: Exec = execProcess): Promise<WorktreeResult> {
  const git = (args: readonly string[], cwd = repoDir) => execOk(exec, "git", args, { cwd });

  const root = await git(["rev-parse", "--show-toplevel"]);
  await git(["check-ref-format", "--branch", branch]);
  const base = await git(["rev-parse", "--verify", "HEAD^{commit}"]);
  const path = resolve(join(dirname(root), `${basename(root)}-worktrees`, branch.replaceAll("/", "-")));

  await git(["worktree", "prune"]);
  const worktrees = parseWorktreeList(await git(["worktree", "list", "--porcelain"]));
  const here = worktrees.find((w) => samePath(w.path, path));
  const elsewhere = worktrees.find((w) => w.branch === branch && !samePath(w.path, path));
  if (elsewhere) throw new Error(`branch ${branch} is already checked out in another worktree: ${elsewhere.path}`);

  if (here) {
    await git(["checkout", "--force", "-B", branch, base], path);
    await git(["clean", "-ffd"], path);
    return { path, branch, base, created: false };
  }
  if (existsSync(path) && readdirSync(path).length > 0) {
    throw new Error(`${path} exists, is not empty and is not a worktree of ${root}; refusing to overwrite it`);
  }
  await git(["worktree", "add", "-B", branch, path, base]);
  return { path, branch, base, created: true };
}
