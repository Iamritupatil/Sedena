import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { listen } from "./helpers.ts";

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer(createApp());
  base = await listen(server);
});

afterAll(() => {
  server.close();
});

describe("GET /orders/:id", () => {
  it("returns 404 when the order does not exist", async () => {
    const res = await fetch(`${base}/orders/nonexistent-order`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "order not found" });
  });
});
