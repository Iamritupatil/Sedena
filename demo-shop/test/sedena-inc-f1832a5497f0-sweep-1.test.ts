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

describe("checkout empty cart", () => {
  it("rejects checkout with an empty items array", async () => {
    const res = await post(`${base}/checkout`, {
      email: "ana@example.com",
      items: []
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "cart is empty" });
  });
});
