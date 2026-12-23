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

describe("payment webhook", () => {
  it("returns 400 when the request body is invalid JSON", async () => {
    const res = await fetch(`${base}/webhooks/payment`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{invalid"
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid JSON" });
  });
});
