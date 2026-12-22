import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIngestServer, validateReport, type CourtOptions } from "../src/ingest/server.ts";
import type { ErrorReport } from "../src/watcher/watcher.ts";

const servers: Array<{ close: () => void }> = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function start(
  handle: (r: ErrorReport) => Promise<unknown>,
  onError: (err: unknown) => void = () => {},
  court?: CourtOptions
): Promise<string> {
  const server = createIngestServer(handle, onError, court);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const report = { service: "shop-api", level: "error", message: "boom", stack: "Error: boom", url: "/x", count: 1 };
const post = (url: string, body: string) => fetch(`${url}/ingest`, { method: "POST", headers: { "content-type": "application/json" }, body });

describe("validateReport", () => {
  it("accepts the shop's payload and rejects bad fields", () => {
    expect(validateReport(report)).toEqual({ ok: true, report });
    expect(validateReport({ service: "shop", level: "error", message: "m", stack: "" }).ok).toBe(true);
    const bad = validateReport({ service: "", level: "error", message: 3, stack: "s", count: 0 });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.problems).toEqual(["service must be a non-empty string", "message must be a non-empty string", "count must be a positive integer"]);
    expect(validateReport(null).ok).toBe(false);
    expect(validateReport("nope").ok).toBe(false);
    expect(validateReport([]).ok).toBe(false);

    const badMeta = validateReport({ service: "s", level: "", message: "m", stack: 123, url: 42, count: 1.5 });
    expect(badMeta.ok).toBe(false);
    expect(!badMeta.ok && badMeta.problems).toEqual([
      "level must be a non-empty string",
      "stack must be a non-empty string",
      "url must be a string",
      "count must be a positive integer"
    ]);
  });
});

describe("POST /ingest", () => {
  it("answers 202 before the Watcher finishes, then hands it the report", async () => {
    let release: () => void = () => {};
    const handled: ErrorReport[] = [];
    const url = await start((r) => {
      handled.push(r);
      return new Promise<void>((resolve) => (release = resolve));
    });
    const res = await post(url, JSON.stringify(report));
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(handled).toEqual([report]));
    release();
  });

  it("rejects invalid JSON, invalid payloads, oversized bodies, other methods and paths", async () => {
    const handle = vi.fn(async () => undefined);
    const url = await start(handle);
    expect((await post(url, "{nope")).status).toBe(400);
    expect((await post(url, JSON.stringify({ service: "x" }))).status).toBe(400);
    expect((await fetch(`${url}/ingest`)).status).toBe(405);
    expect((await fetch(`${url}/other`, { method: "POST", body: "{}" })).status).toBe(404);
    expect((await fetch(`${url}/court`)).status).toBe(404);
    expect((await fetch(`${url}/api/court/fix-all`, { method: "POST", body: "{}" })).status).toBe(404);

    const oversized = JSON.stringify({ ...report, message: "x".repeat(260 * 1024) });
    const bigRes = await post(url, oversized);
    expect(bigRes.status).toBe(413);
    expect(await bigRes.json()).toEqual({ error: "body over 262144 bytes" });

    expect(handle).not.toHaveBeenCalled();
  });

  it("forwards async handler errors to onError without crashing", async () => {
    const errors: unknown[] = [];
    const url = await start(
      async () => {
        throw new Error("watcher failed");
      },
      (err) => errors.push(err)
    );
    const res = await post(url, JSON.stringify(report));
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(errors).toHaveLength(1));
  });
});

describe("ingest server court routes error & edge handling", () => {
  it("handles bad JSON, empty/array/oversized bodies, unknown court endpoints, and thrown action errors", async () => {
    const runsDir = join(mkdtempSync(join(tmpdir(), "sedena-ingest-court-")), "runs");
    const errors: unknown[] = [];
    const url = await start(async () => undefined, (e) => errors.push(e), {
      runsDir,
      enqueue: () => {
        throw new Error("runner crashed");
      }
    });

    // Empty body is rejected on /api/court/order
    const emptyOrder = await fetch(`${url}/api/court/order`, { method: "POST", body: "   " });
    expect(emptyOrder.status).toBe(400);
    expect(await emptyOrder.json()).toEqual({ ok: false, error: "body must be a JSON object" });

    // Array or non-object JSON rejected
    const arrOrder = await fetch(`${url}/api/court/order`, { method: "POST", body: "[]" });
    expect(arrOrder.status).toBe(400);
    expect(await arrOrder.json()).toEqual({ ok: false, error: "body must be a JSON object" });

    // Malformed JSON rejected
    const badJson = await fetch(`${url}/api/court/leave`, { method: "POST", body: "{broken" });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ ok: false, error: "body is not valid JSON" });

    // Oversized body rejected on court POST
    const huge = JSON.stringify({ order: "a".repeat(260 * 1024) });
    const tooBig = await fetch(`${url}/api/court/order`, { method: "POST", body: huge });
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toEqual({ ok: false, error: "body over 262144 bytes" });

    // Unknown /api/court/* route returns 404
    const missingRoute = await fetch(`${url}/api/court/unknown-action`, { method: "POST", body: "{}" });
    expect(missingRoute.status).toBe(404);
    expect(await missingRoute.json()).toEqual({ ok: false, error: "not found" });

    // Thrown error inside court action handler returns 500 and notifies onError
    // Seed an open item so handleFixAll calls deps.enqueue and throws
    const { Ledger } = await import("../src/ledger/ledger.ts");
    await new Ledger(runsDir).create({ id: "inc-boom", kind: "incident", state: "open" });
    const crashRes = await fetch(`${url}/api/court/fix-all`, { method: "POST", body: "{}" });
    expect(crashRes.status).toBe(500);
    expect(await crashRes.json()).toEqual({ ok: false, error: "court action failed" });
    expect(errors.length).toBeGreaterThanOrEqual(1);
  });

  it("handles invalid court-asset encoding, missing/non-file assets, empty-file ranges, and 500 status/report failures", async () => {
    const assetsDir = mkdtempSync(join(tmpdir(), "sedena-ingest-assets-"));
    writeFileSync(join(assetsDir, "empty.png"), Buffer.alloc(0));
    writeFileSync(join(assetsDir, "small.png"), Buffer.from("abcdef"));
    mkdirSync(join(assetsDir, "folder.png"));

    const missingAssetsDir = join(assetsDir, "does-not-exist");
    const errors: unknown[] = [];

    // 1. Missing courtAssetsDir -> 404
    const urlMissingDir = await start(async () => undefined, (e) => errors.push(e), {
      runsDir: join(tmpdir(), "sedena-nonexistent-runs"),
      courtAssetsDir: missingAssetsDir
    });
    expect((await fetch(`${urlMissingDir}/court-assets/emperor-throne.mp4`)).status).toBe(404);

    // 2. Existing assetsDir with malformed URL encoding, directory masquerading as file, zero-byte/invalid ranges
    const fileAsRuns = join(assetsDir, "small.png");
    const url = await start(async () => undefined, (e) => errors.push(e), {
      runsDir: fileAsRuns,
      courtAssetsDir: assetsDir
    });
    expect((await fetch(`${url}/court-assets/%E0%A4%A.png`)).status).toBe(400);
    expect((await fetch(`${url}/court-assets/folder.png`)).status).toBe(404);
    expect((await fetch(`${url}/court-assets/empty.png`, { headers: { range: "bytes=0-0" } })).status).toBe(416);
    expect((await fetch(`${url}/court-assets/small.png`, { headers: { range: "bytes=-" } })).status).toBe(416);
    expect((await fetch(`${url}/court-assets/small.png`, { headers: { range: "bytes=-0" } })).status).toBe(416);
    expect((await fetch(`${url}/court-assets/small.png`, { headers: { range: "bytes=4-2" } })).status).toBe(416);
    expect((await fetch(`${url}/court-assets/small.png`, { headers: { range: "bytes=abc" } })).status).toBe(416);

    // Non-range header ignored -> serves 200
    expect((await fetch(`${url}/court-assets/small.png`, { headers: { range: "items=0-1" } })).status).toBe(200);

    // Invalid runsDir causes /api/status and /report to return 500 and report via onError
    const statusErr = await fetch(`${url}/api/status`);
    expect(statusErr.status).toBe(500);
    expect(await statusErr.json()).toEqual({ error: "failed to read court status" });

    const reportErr = await fetch(`${url}/report`);
    expect(reportErr.status).toBe(500);
    expect(await reportErr.json()).toEqual({ error: "failed to render report" });
    expect(errors.length).toBeGreaterThanOrEqual(2);

    // 3. courtAssetsDir pointing to a regular file causes ENOTDIR -> 500 on /court-assets/*
    const fileAsDir = join(assetsDir, "small.png");
    const urlFileDir = await start(async () => undefined, (e) => errors.push(e), {
      runsDir: join(tmpdir(), "sedena-nonexistent-runs"),
      courtAssetsDir: fileAsDir
    });
    const assetErr = await fetch(`${urlFileDir}/court-assets/small.png`);
    expect(assetErr.status).toBe(500);
    expect(await assetErr.json()).toEqual({ error: "failed to read court asset" });
  });
});
