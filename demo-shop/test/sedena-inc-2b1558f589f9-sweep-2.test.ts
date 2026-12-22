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

describe("refunds missing order", () => {
  it("returns 404 when refunding a non-existent order", async () => {
    const res = await post(`${base}/refunds`, { orderId: "missing-order" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "order not found" });
  });
});
