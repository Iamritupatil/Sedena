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

describe("cart total empty and zero-qty handling", () => {
  it("returns 400 instead of 500 when the cart is empty or has only zero-quantity items", async () => {
    const emptyRes = await post(`${base}/cart/total`, { items: [] });
    expect(emptyRes.status).toBe(400);
    expect(await emptyRes.json()).toEqual({ error: "cart is empty" });

    const zeroQtyRes = await post(`${base}/cart/total`, { items: [{ sku: "MUG-01", qty: 0 }] });
    expect(zeroQtyRes.status).toBe(400);
    expect(await zeroQtyRes.json()).toEqual({ error: "cart is empty" });
  });
});
