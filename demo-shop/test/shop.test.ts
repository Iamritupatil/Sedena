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

interface Created {
  id: string;
  total: number;
  status: string;
}

interface ProductView {
  sku: string;
  price: number;
  stock: number;
}

async function paidOrder(): Promise<string> {
  const checkout = await post(`${base}/checkout`, {
    email: " Ana@Example.com ",
    items: [{ sku: "MUG-01", qty: 2 }, { sku: "STK-04", qty: 1 }]
  });
  const { id } = (await checkout.json()) as Created;
  await post(`${base}/webhooks/payment`, { type: "payment.succeeded", data: { orderId: id } });
  return id;
}

describe("shop happy paths", () => {
  it("lists products", async () => {
    const res = await fetch(`${base}/products`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as ProductView[];
    expect(body).toContainEqual(expect.objectContaining({ sku: "MUG-01", price: 1200 }));
  });

  it("totals a cart", async () => {
    const res = await post(`${base}/cart/total`, { items: [{ sku: "MUG-01", qty: 2 }, { sku: "STK-04", qty: 1 }] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { total: number }).total).toBe(2900);
  });

  it("checks out and shows the order", async () => {
    const checkout = await post(`${base}/checkout`, { email: " Ana@Example.com ", items: [{ sku: "TEE-02", qty: 1 }] });
    expect(checkout.status).toBe(201);
    const created = (await checkout.json()) as Created;
    expect(created).toMatchObject({ total: 2400, status: "pending" });

    const res = await fetch(`${base}/orders/${created.id}`);
    expect(res.status).toBe(200);
    const order = (await res.json()) as Created & { email: string; placedAt: string };
    expect(order).toMatchObject({ id: created.id, email: "ana@example.com", total: 2400, status: "pending" });
    expect(new Date(order.placedAt).toISOString()).toBe(order.placedAt);
  });

  it("marks an order paid from the payment webhook", async () => {
    const id = await paidOrder();
    const order = (await (await fetch(`${base}/orders/${id}`)).json()) as Created;
    expect(order.status).toBe("paid");
  });

  it("refunds a whole paid order", async () => {
    const id = await paidOrder();
    const res = await post(`${base}/refunds`, { orderId: id });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ orderId: id, refunded: 2900, status: "refunded" });
  });

  it("reserves stock", async () => {
    const list = (await (await fetch(`${base}/products`)).json()) as ProductView[];
    const before = list.find((p) => p.sku === "CAP-03")?.stock ?? 0;
    const res = await post(`${base}/inventory/reserve`, { items: [{ sku: "CAP-03", qty: 3 }] });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ reserved: [{ sku: "CAP-03", qty: 3, remaining: before - 3 }] });
  });
});
