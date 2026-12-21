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

describe("payment webhook missing order", () => {
  it("returns 404 when the order does not exist", async () => {
    const res = await post(`${base}/webhooks/payment`, {
      type: "payment.succeeded",
      data: { orderId: "missing-order" }
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "order not found" });
  });
});
