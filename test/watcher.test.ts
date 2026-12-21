import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";
import { appFrames, errorType, fingerprint, normalizeMessage } from "../src/watcher/fingerprint.ts";
import { Watcher } from "../src/watcher/watcher.ts";

const APP = "E:\\projects\\Sedena\\demo-shop";
const stack = (line = 16, extra = "") =>
  [
    "TypeError: Reduce of empty array with no initial value",
    "    at Array.reduce (<anonymous>)",
    `    at file:///E:/projects/Sedena/demo-shop/src/routes/cart.ts:${line}:73`,
    "    at Layer.handleRequest (E:\\projects\\Sedena\\demo-shop\\node_modules\\router\\lib\\layer.js:152:17)",
    "    at next (E:\\projects\\Sedena\\demo-shop\\src\\app.ts:15:7)",
    "    at helper (E:\\projects\\Sedena\\demo-shop\\src\\lines.ts:20:3)",
    "    at more (E:\\projects\\Sedena\\demo-shop\\src\\store.ts:1:1)",
    extra
  ].join("\n");

describe("fingerprint", () => {
  it("reads the error type from the stack", () => {
    expect(errorType(stack())).toBe("TypeError");
    expect(errorType("something odd")).toBe("Error");
  });

  it("normalizes numbers and ids in the message", () => {
    expect(normalizeMessage("unknown sku GHOST-404 in order 3f2b1c9e-1111-4a4a-9b9b-0123456789ab, qty 3")).toBe("unknown sku <id> in order <id>, qty <n>");
    expect(normalizeMessage("Cannot read properties of undefined (reading 'stock')")).toBe("Cannot read properties of undefined (reading 'stock')");
  });

  it("keeps the top 3 frames from the app's own files, relative to the app folder", () => {
    expect(appFrames(stack(), APP)).toEqual([
      { fn: "<anonymous>", file: "src/routes/cart.ts", line: 16 },
      { fn: "next", file: "src/app.ts", line: 15 },
      { fn: "helper", file: "src/lines.ts", line: 20 }
    ]);
    const posixStack = [
      "TypeError: Reduce of empty array with no initial value",
      "    at file:///opt/app/demo-shop/src/routes/cart.ts:16:73",
      "    at Layer.handleRequest (/opt/app/demo-shop/node_modules/router/lib/layer.js:152:17)",
      "    at next (/opt/app/demo-shop/src/app.ts:15:7)"
    ].join("\n");
    expect(appFrames(posixStack, "/opt/app/demo-shop")).toEqual([
      { fn: "<anonymous>", file: "src/routes/cart.ts", line: 16 },
      { fn: "next", file: "src/app.ts", line: 15 }
    ]);

    const longNonFrame = `Error: x\n    at ${"a ".repeat(10_000)}no-line\n    at ${":".repeat(20_000)}\n    at /opt/app/demo-shop/src/app.ts:9:3`;
    expect(appFrames(longNonFrame, "/opt/app/demo-shop")).toEqual([{ fn: "<anonymous>", file: "src/app.ts", line: 9 }]);
  });

  it("is the same for the same error with other numbers, and differs for another place", () => {
    const a = fingerprint("total 12 failed", stack(), APP);
    expect(fingerprint("total 99 failed", stack(), APP).hash).toBe(a.hash);
    expect(fingerprint("total 12 failed", stack(17), APP).hash).not.toBe(a.hash);
  });
});

describe("Watcher", () => {
  it("opens one incident for a new error and only raises the counter for repeats", async () => {
    const runsDir = join(mkdtempSync(join(tmpdir(), "sedena-watch-")), "runs");
    const ledger = new Ledger(runsDir);
    const log = new RunLog(runsDir, () => new Date("2026-12-20T22:00:00Z"));
    const opened: string[] = [];
    const watcher = new Watcher(ledger, log, APP, (id) => opened.push(id));
    const report = { service: "shop-api", level: "error", message: "Reduce of empty array with no initial value by ana@example.com", stack: stack(), url: "/cart/total", count: 1 };

    const results = await Promise.all([watcher.handle(report), watcher.handle(report), watcher.handle(report)]);

    expect(results.map((r) => r.kind)).toEqual(["opened", "repeat", "repeat"]);
    expect(opened).toEqual([results[0]!.id]);
    const items = await ledger.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "incident", state: "open", count: 3, error: { type: "TypeError", url: "/cart/total" } });
    expect(items[0]!.error!.message).toContain("[email]");
    const events = readFileSync(join(runsDir, "night-2026-12-20.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event);
    expect(events).toEqual(["incident.opened", "incident.repeat", "incident.repeat"]);
  });

  it("opens a second incident for a different error", async () => {
    const runsDir = join(mkdtempSync(join(tmpdir(), "sedena-watch-")), "runs");
    const watcher = new Watcher(new Ledger(runsDir), new RunLog(runsDir), APP);
    const a = await watcher.handle({ service: "s", level: "error", message: "x", stack: stack(16) });
    const b = await watcher.handle({ service: "s", level: "error", message: "x", stack: stack(30) });
    expect(a.kind).toBe("opened");
    expect(b.kind).toBe("opened");
    expect(a.id).not.toBe(b.id);
  });
});
