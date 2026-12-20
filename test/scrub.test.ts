import { describe, expect, it } from "vitest";
import { scrub, scrubDeep } from "../src/safety/scrub.ts";

const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

describe("scrub", () => {
  it("masks emails", () => {
    expect(scrub("order for Ana.Silva+shop@example.co.uk failed")).toBe("order for [email] failed");
  });

  it("masks bearer tokens, known API key prefixes and key=value secrets", () => {
    const fakeJwt = [b64url({ alg: "HS256", typ: "JWT" }), b64url({ sub: "1234567890", name: "Ana" }), "signature_part"].join(".");
    expect(scrub(`Authorization: Bearer ${fakeJwt}`)).toBe("Authorization: Bearer [token]");
    expect(scrub(`key ${"sk-ant"}-api03-abcdefghijklmnopqrstuv here`)).toBe("key [token] here");
    expect(scrub(`gh ${"ghp_"}0123456789abcdefghijABCDEFGHIJ`)).toBe("gh [token]");
    expect(scrub(`sonar ${"squ_"}0123456789abcdef0123456789abcdef`)).toBe("sonar [token]");
    expect(scrub(`aws ${"AKIA"}ABCDEFGHIJKLMNOP`)).toBe("aws [token]");
    expect(scrub("GET /x?api_key=demo_secret_token_123&x=1")).toBe("GET /x?api_key=[token]&x=1");
    expect(scrub('{"password": "demo_password_value"}')).toBe('{"password": "[token]"}');
  });

  it("masks card numbers that pass the Luhn check, with or without separators", () => {
    expect(scrub("card 4111 1111 1111 1111 declined")).toBe("card [card] declined");
    expect(scrub("card 5500-0000-0000-0004")).toBe("card [card]");
    expect(scrub("card 4111111111111111")).toBe("card [card]");
    expect(scrub("order 1234567890123456")).toBe("order 1234567890123456");
  });

  it("masks phone numbers", () => {
    expect(scrub("call +1 415-555-0132 now")).toBe("call [phone] now");
    expect(scrub("call +44 20 7946 0958")).toBe("call [phone]");
    expect(scrub("call (415) 555-0132")).toBe("call [phone]");
    expect(scrub("call 415.555.0132")).toBe("call [phone]");
  });

  it("masks IPv4 and IPv6 addresses", () => {
    expect(scrub("from 192.168.1.20 and 10.0.0.1")).toBe("from [ip] and [ip]");
    expect(scrub("from 2001:0db8:85a3:0000:0000:8a2e:0370:7334")).toBe("from [ip]");
    expect(scrub("from fe80::1ff:fe23:4567:890a and ::1")).toBe("from [ip] and [ip]");
  });

  it("leaves stack frames, dates and ordinary numbers alone", () => {
    const stack = [
      "TypeError: Reduce of empty array with no initial value",
      "    at Array.reduce (<anonymous>)",
      "    at file:///E:/projects/Sedena/demo-shop/src/routes/cart.ts:16:73",
      "    at Layer.handleRequest (E:\\projects\\Sedena\\demo-shop\\node_modules\\router\\lib\\layer.js:152:17)"
    ].join("\n");
    expect(scrub(stack)).toBe(stack);
    expect(scrub("placed 2026-12-20T22:15:03.120Z, total 2900, qty 3")).toBe("placed 2026-12-20T22:15:03.120Z, total 2900, qty 3");
  });

  it("scrubs every string in a nested value", () => {
    expect(scrubDeep({ a: ["x@y.io", 3], b: { c: "10.1.2.3" } })).toEqual({ a: ["[email]", 3], b: { c: "[ip]" } });
  });
});
