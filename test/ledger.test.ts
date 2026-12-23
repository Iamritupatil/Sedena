import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { GENESIS_HASH, Ledger, RunLog } from "../src/ledger/ledger.ts";
import { verifyLogChain } from "../src/ledger/verify.ts";

const runsDir = () => join(mkdtempSync(join(tmpdir(), "sedena-ledger-")), "runs");

describe("Ledger", () => {
  it("creates an item once, updates it atomically and lists it", async () => {
    const ledger = new Ledger(runsDir());
    expect(await ledger.create({ id: "inc-1", kind: "incident", state: "open", count: 1 })).toBe(true);
    expect(await ledger.create({ id: "inc-1", kind: "incident", state: "open", count: 1 })).toBe(false);

    await Promise.all(Array.from({ length: 20 }, () => ledger.update("inc-1", (i) => ({ count: (i.count ?? 0) + 1 }))));

    const item = await ledger.get("inc-1");
    expect(item).toMatchObject({ id: "inc-1", kind: "incident", state: "open", count: 21, stepsDone: [], evidence: {} });
    expect(readdirSync(ledger.itemsDir)).toEqual(["inc-1.json"]);
    expect((await ledger.list()).map((i) => i.id)).toEqual(["inc-1"]);
  });

  it("records a step once, with scrubbed evidence", async () => {
    const ledger = new Ledger(runsDir());
    await ledger.create({ id: "inc-2", kind: "incident", state: "open" });
    await ledger.stepDone("inc-2", "investigate", { note: "user a@b.io" }, "investigated");
    const item = await ledger.stepDone("inc-2", "investigate", { note: "again" }, "investigated");
    expect(item.stepsDone).toEqual(["investigate"]);
    await ledger.stepDone("inc-2", "fix", {}, "fixed");
    expect((await ledger.get("inc-2"))?.stepsDone).toEqual(["investigate", "fix"]);
    expect(JSON.stringify((await ledger.get("inc-2"))?.evidence)).not.toContain("a@b.io");
  });

  it("returns undefined for an unknown item, an empty list without runs/, and rejects unsafe ids", async () => {
    const ledger = new Ledger(runsDir());
    expect(await ledger.get("nope")).toBeUndefined();
    expect(await ledger.list()).toEqual([]);
    await expect(ledger.get("../x")).rejects.toThrow(/invalid item id/);
  });
});

describe("RunLog", () => {
  it("appends one scrubbed, SHA-256 hash-chained JSON line per event to night-YYYY-MM-DD.jsonl", async () => {
    const dir = runsDir();
    const log = new RunLog(dir, () => new Date("2026-12-20T23:59:00Z"));
    await log.append({ event: "incident.opened", id: "inc-1", message: "from 10.0.0.1" });
    await log.append({ event: "incident.repeat", id: "inc-1", count: 2 });
    const lines = readFileSync(join(dir, "night-2026-12-20.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ at: "2026-12-20T23:59:00.000Z", event: "incident.opened", id: "inc-1", message: "from [ip]", prevHash: GENESIS_HASH });
    expect(typeof lines[0]!["hash"]).toBe("string");
    expect(lines[1]).toMatchObject({ at: "2026-12-20T23:59:00.000Z", event: "incident.repeat", id: "inc-1", count: 2, prevHash: lines[0]!["hash"] });
    expect(await verifyLogChain(dir)).toMatchObject({ ok: true, totalLines: 2, hashedLines: 2, legacyLines: 0 });
  });

  it("writes a heartbeat now and then every interval until stopped", async () => {
    const dir = runsDir();
    const log = new RunLog(dir, () => new Date("2026-12-21T01:00:00Z"));
    vi.useFakeTimers();
    try {
      const stop = log.startHeartbeat(60_000);
      vi.advanceTimersByTime(120_000);
      stop();
      vi.advanceTimersByTime(120_000);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => {
      const lines = readFileSync(join(dir, "night-2026-12-21.jsonl"), "utf8").trim().split("\n");
      expect(lines).toHaveLength(3);
      expect(lines.every((l) => JSON.parse(l).event === "heartbeat")).toBe(true);
    });
  });

  it("keeps the hash chain valid when two RunLog instances take turns or contend concurrently", async () => {
    const dir = runsDir();
    const clock = () => new Date("2026-12-21T02:00:00Z");
    const logA = new RunLog(dir, clock);
    const logB = new RunLog(dir, clock);

    await logA.append({ event: "sedena.started", pid: 1 });
    await logB.append({ event: "report.generated", pid: 2 });
    await logA.append({ event: "heartbeat", pid: 1 });
    await logB.append({ event: "report.sent", pid: 2 });
    await Promise.all([
      logA.append({ event: "step.started", pid: 1 }),
      logB.append({ event: "report.saved", pid: 2 }),
      logA.append({ event: "step.finished", pid: 1 }),
      logB.append({ event: "report.done", pid: 2 })
    ]);

    const lines = readFileSync(join(dir, "night-2026-12-21.jsonl"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(8);
    expect(await verifyLogChain(dir)).toMatchObject({ ok: true, totalLines: 8, hashedLines: 8, errors: [] });
  });

  it("waits briefly for an active lock before appending", async () => {
    const dir = runsDir();
    mkdirSync(dir, { recursive: true });
    const clock = () => new Date("2026-12-21T02:30:00Z");
    const log = new RunLog(dir, clock);
    const lockFile = `${log.fileFor(clock())}.lock`;
    writeFileSync(lockFile, "other-pid:active\n");
    setTimeout(() => rmSync(lockFile, { force: true }), 40);

    await log.append({ event: "after.active.lock" });
    expect(await verifyLogChain(dir)).toMatchObject({ ok: true, totalLines: 1, hashedLines: 1, errors: [] });
  });

  it("keeps all lines and a valid hash chain when two real processes write concurrently", async () => {
    const dir = runsDir();
    const ledgerModule = pathToFileURL(resolve("src/ledger/ledger.ts")).href;
    const script = [
      `import { RunLog } from ${JSON.stringify(ledgerModule)};`,
      "const [dir, worker, count] = process.argv.slice(1);",
      "const log = new RunLog(dir, () => new Date('2026-12-21T03:00:00Z'));",
      "for (let i = 0; i < Number(count); i++) {",
      "  await log.append({ event: 'worker.tick', worker, i });",
      "}"
    ].join("\n");

    const runWorker = (worker: string, count: number) =>
      new Promise<void>((ok, fail) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script, dir, worker, String(count)], {
          stdio: ["ignore", "pipe", "pipe"]
        });
        let stderr = "";
        child.stderr.on("data", (d) => (stderr += String(d)));
        child.on("error", fail);
        child.on("exit", (code) => (code === 0 ? ok() : fail(new Error(`worker ${worker} exited ${code}: ${stderr}`))));
      });

    await Promise.all([runWorker("A", 20), runWorker("B", 20)]);

    const lines = readFileSync(join(dir, "night-2026-12-21.jsonl"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(40);
    expect(await verifyLogChain(dir)).toMatchObject({ ok: true, totalLines: 40, hashedLines: 40, errors: [] });
  });

  it("clears a stale lock older than 10 seconds and appends", async () => {
    const dir = runsDir();
    mkdirSync(dir, { recursive: true });
    const clock = () => new Date("2026-12-21T04:00:00Z");
    const log = new RunLog(dir, clock);
    const lockFile = `${log.fileFor(clock())}.lock`;
    writeFileSync(lockFile, "999999:dead\n");
    const old = new Date(Date.now() - 15_000);
    utimesSync(lockFile, old, old);

    await log.append({ event: "after.stale" });

    expect(existsSync(lockFile)).toBe(false);
    expect(await verifyLogChain(dir)).toMatchObject({ ok: true, totalLines: 1, hashedLines: 1, errors: [] });
  });

  it("releases the lock even when a write fails", async () => {
    const dir = runsDir();
    const clock = () => new Date("2026-12-21T05:00:00Z");
    const log = new RunLog(dir, clock);
    const logFile = log.fileFor(clock());
    const lockFile = `${logFile}.lock`;
    mkdirSync(logFile, { recursive: true });

    await expect(log.append({ event: "will.fail" })).rejects.toThrow();
    expect(existsSync(lockFile)).toBe(false);

    rmSync(logFile, { recursive: true, force: true });
    await log.append({ event: "recovered" });
    expect(existsSync(lockFile)).toBe(false);
    expect(await verifyLogChain(dir)).toMatchObject({ ok: true, totalLines: 1, hashedLines: 1, errors: [] });
  });
});
