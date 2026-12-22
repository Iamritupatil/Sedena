import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { listen, post } from "./helpers.ts";

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer(createApp());
  base = await listen(server);
});

afterAll(() => {
  server.close();
});

describe("inventory reserve", () => {
  it("returns 404 when reserving an unknown sku", async () => {
    const res = await post(`${base}/inventory/reserve`, { items: [{ sku: "NOPE-99", qty: 1 }] });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "unknown sku NOPE-99" });
  });
});
