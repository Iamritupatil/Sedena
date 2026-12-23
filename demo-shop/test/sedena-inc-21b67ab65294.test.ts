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

describe("line-item refund", () => {
  it("refunds a single item by sku without leaving an undefined hole", async () => {
    const checkout = await post(`${base}/checkout`, {
      email: "ana@example.com",
      items: [{ sku: "MUG-01", qty: 2 }, { sku: "STK-04", qty: 1 }]
    });
    const { id } = (await checkout.json()) as { id: string };
    await post(`${base}/webhooks/payment`, { type: "payment.succeeded", data: { orderId: id } });

    const res = await post(`${base}/refunds`, { orderId: id, sku: "MUG-01" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ orderId: id, refunded: 2400, status: "partially_refunded" });
  });
});
