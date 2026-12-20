import { createServer, type Server } from "node:http";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { errorHandler } from "../src/report.ts";
import { listen } from "./helpers.ts";

let shop: Server;
let shopUrl: string;

beforeAll(async () => {
  const app = express();
  app.get("/boom", () => {
    throw new Error("boom");
  });
  app.get("/ok", (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);
  shop = createServer(app);
  shopUrl = await listen(shop);
});

afterAll(() => {
  shop.close();
});

afterEach(() => {
  delete process.env.SEDENA_INGEST_URL;
});

describe("error reporting", () => {
  it("posts an unhandled error to Sedena and answers 500", async () => {
    const received: unknown[] = [];
    const sedena = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        received.push({ path: req.url, body: JSON.parse(body) });
        res.writeHead(202).end();
      });
    });
    process.env.SEDENA_INGEST_URL = await listen(sedena);

    const res = await fetch(`${shopUrl}/boom`);
    expect(res.status).toBe(500);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toEqual({
      path: "/ingest",
      body: { service: "shop-api", level: "error", message: "boom", stack: expect.stringContaining("Error: boom"), url: "/boom", count: 1 }
    });
    sedena.close();
  });

  it("keeps serving when Sedena is down", async () => {
    const gone = createServer();
    const goneUrl = await listen(gone);
    gone.close();
    process.env.SEDENA_INGEST_URL = goneUrl;

    expect((await fetch(`${shopUrl}/boom`)).status).toBe(500);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await fetch(`${shopUrl}/ok`)).status).toBe(200);
  });
});
