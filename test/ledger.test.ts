import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
});
