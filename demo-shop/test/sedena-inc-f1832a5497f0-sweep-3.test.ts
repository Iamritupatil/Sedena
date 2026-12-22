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

describe("refunds empty order check", () => {
  it("rejects refunding a paid order with no items", async () => {
    const checkout = await post(`${base}/checkout`, {
      email: "ana@example.com",
      items: []
    });
    expect(checkout.status).toBe(201);
    const { id } = (await checkout.json()) as { id: string };

    const webhook = await post(`${base}/webhooks/payment`, {
      type: "payment.succeeded",
      data: { orderId: id }
    });
    expect(webhook.status).toBe(200);

    const res = await post(`${base}/refunds`, { orderId: id });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "nothing left to refund" });
  });
});
