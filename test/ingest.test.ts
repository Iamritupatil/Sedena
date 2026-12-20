import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIngestServer, validateReport } from "../src/ingest/server.ts";
import type { ErrorReport } from "../src/watcher/watcher.ts";

const servers: Array<{ close: () => void }> = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function start(handle: (r: ErrorReport) => Promise<unknown>): Promise<string> {
  const server = createIngestServer(handle);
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
    const bad = validateReport({ service: "", level: "error", message: 3, stack: "s", count: 0 });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.problems).toEqual(["service must be a non-empty string", "message must be a non-empty string", "count must be a positive integer"]);
    expect(validateReport([]).ok).toBe(false);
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

  it("rejects invalid JSON, invalid payloads, other methods and paths", async () => {
    const handle = vi.fn(async () => undefined);
    const url = await start(handle);
    expect((await post(url, "{nope")).status).toBe(400);
    expect((await post(url, JSON.stringify({ service: "x" }))).status).toBe(400);
    expect((await fetch(`${url}/ingest`)).status).toBe(405);
    expect((await fetch(`${url}/other`, { method: "POST", body: "{}" })).status).toBe(404);
    expect(handle).not.toHaveBeenCalled();
  });
});
