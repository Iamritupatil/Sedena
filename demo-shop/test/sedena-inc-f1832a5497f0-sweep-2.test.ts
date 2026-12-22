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

describe("inventory reserve empty items guard", () => {
  it("rejects reserving an empty items list with 400", async () => {
    const res = await post(`${base}/inventory/reserve`, { items: [] });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "nothing to reserve" });
  });
});
