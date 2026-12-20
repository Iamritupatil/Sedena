import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.invalid" }
  }).trim();

/** A new local repository with one commit holding README.md. Returns its path. */
export function scratchRepo(prefix = "sedena-repo-"): string {
  const parent = mkdtempSync(join(tmpdir(), prefix));
  const repo = join(parent, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  // Byte-exact checkouts whatever the machine's global core.autocrlf says.
  git(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "README.md"), "hello\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  return repo;
}
