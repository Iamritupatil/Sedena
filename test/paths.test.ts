import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { costsFile } from "../src/cost/meter.ts";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";
import { reportFileFor } from "../src/report/reporter.ts";
import { resolveDirEntry, resolveRootDir, resolveWithin, safeBasename } from "../src/safety/paths.ts";

describe("safety/paths", () => {
  it("resolves normal relative paths inside baseDir", () => {
    const base = mkdtempSync(join(tmpdir(), "sedena-paths-"));
    expect(resolveWithin(base, "costs.jsonl")).toBe(join(resolve(base), "costs.jsonl"));
    expect(resolveWithin(base, "items", "inc-1.json")).toBe(join(resolve(base), "items", "inc-1.json"));
    expect(resolveWithin(base, ".")).toBe(resolve(base));
  });

  it("rejects traversal, sibling prefixes, absolute child paths, and null bytes", () => {
    const base = join(tmpdir(), "sedena-paths-base", "runs");
    expect(() => resolveWithin(base, "../secret.json")).toThrow(/escapes/);
    expect(() => resolveWithin(base, "..")).toThrow(/escapes/);
    expect(() => resolveWithin(base, "sub/../../secret.json")).toThrow(/escapes/);
    expect(() => resolveWithin(base, "../runs-evil/payload.json")).toThrow(/escapes/);
    expect(() => resolveWithin(base, "/etc/passwd")).toThrow(/relative/);
    expect(() => resolveWithin(base, "C:\\Windows\\System32\\cmd.exe")).toThrow(/relative/);
    expect(() => resolveWithin(base, join(base, "child.json"))).toThrow(/relative/);
    expect(() => resolveWithin(base, "bad\0file.json")).toThrow(/null byte/);
    expect(() => resolveWithin(`${base}\0`, "ok.json")).toThrow(/null byte/);
    expect(() => resolveWithin(base, "")).toThrow(/non-empty/);
    expect(() => resolveWithin("   ", "ok.json")).toThrow(/non-empty/);
  });

  it("validates root directories outside cwd while rejecting traversal, roots, system dirs, null bytes, and empty strings", () => {
    expect(resolveRootDir(tmpdir())).toBe(resolve(tmpdir()));
    expect(resolveRootDir(join(tmpdir(), "sedena-tmp-runs"))).toBe(resolve(join(tmpdir(), "sedena-tmp-runs")));
    expect(resolveRootDir("runs")).toBe(resolve("runs"));
    expect(resolveRootDir(join(process.cwd(), "runs"))).toBe(resolve("runs"));
    if (process.platform === "win32") {
      expect(resolveRootDir("E:\\sedena-6h-backup")).toBe(resolve("E:\\sedena-6h-backup"));
    } else {
      expect(resolveRootDir("/tmp/sedena-6h-backup")).toBe(resolve("/tmp/sedena-6h-backup"));
    }

    expect(() => resolveRootDir("../runs")).toThrow(/\.\./);
    expect(() => resolveRootDir("runs/../other")).toThrow(/\.\./);
    expect(() => resolveRootDir(parse(tmpdir()).root)).toThrow(/filesystem root/);
    expect(() => resolveRootDir("runs\0evil")).toThrow(/null byte/);
    expect(() => resolveRootDir("")).toThrow(/non-empty/);
    expect(() => resolveRootDir("   ")).toThrow(/non-empty/);

    if (process.platform === "win32") {
      const winDir = process.env["SystemRoot"] ?? "C:\\Windows";
      expect(() => resolveRootDir(join(winDir, "Temp", "sedena"))).toThrow(/system directory/);
      expect(() => resolveRootDir(winDir.toLowerCase())).toThrow(/system directory/);
    } else {
      expect(() => resolveRootDir("/etc/sedena")).toThrow(/system directory/);
      expect(() => resolveRootDir("/proc/self")).toThrow(/system directory/);
    }
  });

  it("validates single filename segments and verified directory entries", () => {
    const dir = mkdtempSync(join(tmpdir(), "sedena-entries-"));
    writeFileSync(join(dir, "night-2026-12-20.jsonl"), "{}\n");

    expect(safeBasename("report-2026-12-20.md")).toBe("report-2026-12-20.md");
    expect(() => safeBasename("")).toThrow(/non-empty/);
    expect(() => safeBasename(".")).toThrow(/unsafe/);
    expect(() => safeBasename("..")).toThrow(/unsafe/);
    expect(() => safeBasename("a/b")).toThrow(/unsafe/);
    expect(() => safeBasename("a\\b")).toThrow(/unsafe/);
    expect(() => safeBasename("a\0b")).toThrow(/null byte/);

    expect(resolveDirEntry(dir, "night-2026-12-20.jsonl", ["night-2026-12-20.jsonl"])).toBe(join(resolve(dir), "night-2026-12-20.jsonl"));
    expect(() => resolveDirEntry(dir, "../night-2026-12-20.jsonl", ["night-2026-12-20.jsonl"])).toThrow(/not found/);
    expect(() => resolveDirEntry(dir, "../evil", ["../evil"])).toThrow(/unsafe/);
  });

  it("protects ledger, cost, and report path helpers against traversal and null bytes", () => {
    const runsDir = join(tmpdir(), "sedena-paths-callers");
    expect(costsFile(runsDir)).toBe(join(resolve(runsDir), "costs.jsonl"));
    expect(() => costsFile(`${runsDir}\0`)).toThrow(/null byte/);
    expect(() => reportFileFor(runsDir, "../evil")).toThrow(/unsafe/);
    expect(() => new Ledger(`${runsDir}\0`)).toThrow(/null byte/);
    expect(() => new RunLog(`${runsDir}\0`)).toThrow(/null byte/);
  });
});
