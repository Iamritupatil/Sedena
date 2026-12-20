import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resetWorktree } from "../src/tools/git.ts";
import { git, scratchRepo } from "./helpers/git-repo.ts";

describe("resetWorktree", () => {
  it("creates a worktree on a new branch next to the repository", async () => {
    const repo = scratchRepo();
    const result = await resetWorktree(repo, "fix/crash-1");

    expect(result.created).toBe(true);
    expect(result.path).toBe(join(repo, "..", "repo-worktrees", "fix-crash-1"));
    expect(git(result.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("fix/crash-1");
    expect(result.base).toBe(git(repo, "rev-parse", "HEAD"));
    expect(readFileSync(join(result.path, "README.md"), "utf8")).toBe("hello\n");
  });

  it("is safe to run twice: the second call resets edits, commits and untracked files", async () => {
    const repo = scratchRepo();
    const first = await resetWorktree(repo, "work");
    writeFileSync(join(first.path, "README.md"), "dirty\n");
    git(first.path, "commit", "-q", "-am", "agent commit");
    writeFileSync(join(first.path, "README.md"), "dirtier\n");
    writeFileSync(join(first.path, "stray.txt"), "x\n");

    const second = await resetWorktree(repo, "work");

    expect(second.created).toBe(false);
    expect(second.path).toBe(first.path);
    expect(git(second.path, "rev-parse", "HEAD")).toBe(first.base);
    expect(readFileSync(join(second.path, "README.md"), "utf8")).toBe("hello\n");
    expect(existsSync(join(second.path, "stray.txt"))).toBe(false);
    expect(git(second.path, "status", "--porcelain")).toBe("");
  });

  it("recreates a worktree whose folder was deleted, resetting the existing branch", async () => {
    const repo = scratchRepo();
    const first = await resetWorktree(repo, "work");
    git(first.path, "commit", "-q", "--allow-empty", "-m", "old work");
    await import("node:fs/promises").then((fs) => fs.rm(first.path, { recursive: true, force: true }));

    const again = await resetWorktree(repo, "work");

    expect(again.created).toBe(true);
    expect(git(again.path, "rev-parse", "HEAD")).toBe(first.base);
  });

  it("refuses a non-empty folder that is not its worktree, and a branch checked out elsewhere", async () => {
    const repo = scratchRepo();
    const occupied = join(repo, "..", "repo-worktrees", "a");
    mkdirSync(occupied, { recursive: true });
    writeFileSync(join(occupied, "keep.txt"), "mine\n");
    await expect(resetWorktree(repo, "a")).rejects.toThrow(/refusing to overwrite/);
    expect(readFileSync(join(occupied, "keep.txt"), "utf8")).toBe("mine\n");

    git(repo, "worktree", "add", "-q", "-b", "b", join(repo, "..", "other"));
    await expect(resetWorktree(repo, "b")).rejects.toThrow(/already checked out/);
  });

  it("rejects an invalid branch name", async () => {
    await expect(resetWorktree(scratchRepo(), "bad..name")).rejects.toThrow(/check-ref-format/);
  });
});
