import { describe, expect, it } from "vitest";
import { functionModel } from "@future-agi/omega-core/testing";
import { changedLinesFromDiff, omegaReviewer, validateReviewAnswer, type ReviewInput } from "../src/verify/reviewer.ts";

const DIFF = [
  "diff --git a/src/cart.ts b/src/cart.ts",
  "index 1111111..2222222 100644",
  "--- a/src/cart.ts",
  "+++ b/src/cart.ts",
  "@@ -1,4 +1,4 @@",
  " export function total(lines: number[]) {",
  "-  if (lines.length < 0) return 0;",
  "+  if (lines.length === 0) return 0;",
  "   return lines.reduce((a, b) => a + b);",
  " }",
  "diff --git a/test/sedena-inc-1.test.ts b/test/sedena-inc-1.test.ts",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/test/sedena-inc-1.test.ts",
  "@@ -0,0 +1,4 @@",
  "+import { expect, it } from \"vitest\";",
  "+it(\"handles empty lines\", () => {",
  "+  expect(total([])).toBe(0);",
  "+});"
].join("\n");

const BASE_INPUT: ReviewInput = {
  kind: "incident",
  error: {
    type: "TypeError",
    message: "Reduce of empty array with no initial value",
    url: "/cart/total",
    stack: "TypeError: Reduce of empty array\n    at total (src/cart.ts:3:17)"
  },
  sonar: { status: "found", issueKey: "AX1", ruleKey: "typescript:S3981", file: "src/cart.ts", message: "Collection size is never negative", createdDaysAgo: 5 },
  diagnosis: { cause: "length < 0 is never true", files: ["src/cart.ts"], lines: [{ file: "src/cart.ts", start: 2, end: 2 }] },
  diff: DIFF
};

describe("omegaReviewer", () => {
  it("returns ok when the agent finds no concrete flaw", async () => {
    const model = functionModel({
      id: "fake:reviewer",
      respond: () => ({
        content: JSON.stringify({ verdict: "ok", reason: "empty check guards reduce", file: null, line: null, failingInput: null }),
        usage: { inputTokens: 100, outputTokens: 20 }
      })
    });
    const review = await omegaReviewer(model)(BASE_INPUT);
    expect(review).toMatchObject({
      status: "ok",
      reason: "empty check guards reduce",
      model: "fake:reviewer",
      usage: { inputTokens: 100, outputTokens: 20 }
    });
    expect(JSON.stringify(model.requests[0]!.messages)).toContain("Structured output contract");
  });

  it("returns object when the agent names a changed line and a concrete failingInput", async () => {
    const model = functionModel({
      id: "fake:reviewer",
      respond: () =>
        JSON.stringify({
          verdict: "object",
          reason: "still crashes when lines is undefined",
          file: "src/cart.ts",
          line: 2,
          failingInput: "undefined"
        })
    });
    const review = await omegaReviewer(model)(BASE_INPUT);
    expect(review).toMatchObject({
      status: "object",
      reason: "still crashes when lines is undefined",
      file: "src/cart.ts",
      line: 2,
      failingInput: "undefined"
    });
  });

  it("matches changed lines when appPath differs between diff and file", () => {
    const res = validateReviewAnswer(
      {
        verdict: "object",
        reason: "misses null input",
        file: "shop/src/cart.ts",
        line: 2,
        failingInput: "null"
      },
      { ...BASE_INPUT, appPath: "shop" }
    );
    expect(res).toMatchObject({ status: "object", file: "src/cart.ts", line: 2, failingInput: "null" });
  });

  it("ignores weak objections and returns not_checked", () => {
    // Unchanged context line (line 3 was not changed)
    expect(
      validateReviewAnswer(
        { verdict: "object", reason: "bad", file: "src/cart.ts", line: 3, failingInput: "[]" },
        BASE_INPUT
      ).status
    ).toBe("not_checked");

    // File not in diff
    expect(
      validateReviewAnswer(
        { verdict: "object", reason: "bad", file: "src/other.ts", line: 2, failingInput: "[]" },
        BASE_INPUT
      ).status
    ).toBe("not_checked");

    // Missing or non-concrete failingInput
    expect(
      validateReviewAnswer(
        { verdict: "object", reason: "bad", file: "src/cart.ts", line: 2, failingInput: "" },
        BASE_INPUT
      ).status
    ).toBe("not_checked");
    expect(
      validateReviewAnswer(
        { verdict: "object", reason: "bad", file: "src/cart.ts", line: 2, failingInput: "N/A" },
        BASE_INPUT
      ).status
    ).toBe("not_checked");

    // Missing reason or line
    expect(
      validateReviewAnswer(
        { verdict: "object", reason: " ", file: "src/cart.ts", line: 2, failingInput: "[]" },
        BASE_INPUT
      ).status
    ).toBe("not_checked");
    expect(
      validateReviewAnswer(
        { verdict: "object", reason: "bad", file: "src/cart.ts", line: null, failingInput: "[]" },
        BASE_INPUT
      ).status
    ).toBe("not_checked");
  });

  it("returns not_checked without a model, on invalid JSON, or on agent error", async () => {
    expect(await omegaReviewer(undefined)(BASE_INPUT)).toEqual({
      status: "not_checked",
      reason: "no model configured"
    });

    const invalid = functionModel({ id: "fake:bad", respond: () => "not json at all" });
    expect((await omegaReviewer(invalid)(BASE_INPUT)).status).toBe("not_checked");

    const broken = functionModel({
      id: "fake:err",
      respond: () => {
        throw new Error("provider 503");
      }
    });
    const errored = await omegaReviewer(broken)(BASE_INPUT);
    expect(errored.status).toBe("not_checked");
    expect(errored.reason).toContain("provider 503");
  });

  it("scrubs secrets from the error, diagnosis, diff (including test), and returned objection", async () => {
    const secretDiff = [
      DIFF,
      "+++ b/test/sedena-inc-1.test.ts",
      "+const tok = 'ghp_1234567890abcdefghij1234567890';",
      "+const mail = 'alice@example.com';"
    ].join("\n");
    const model = functionModel({
      id: "fake:scrub",
      respond: () =>
        JSON.stringify({
          verdict: "object",
          reason: "leaks alice@example.com and sk-1234567890abcdef1234",
          file: "src/cart.ts",
          line: 2,
          failingInput: "Bearer secret_token_value_12345"
        })
    });
    const outcome = await omegaReviewer(model)({
      ...BASE_INPUT,
      error: {
        type: "Error",
        message: "auth failed for Bearer topsecret12345 from 10.20.30.40",
        url: "/pay",
        stack: "at src/cart.ts:2:1"
      },
      diagnosis: { cause: "token sk-1234567890abcdef1234 leaked", files: ["src/cart.ts"], lines: [{ file: "src/cart.ts", start: 2, end: 2 }] },
      diff: secretDiff
    });

    const sent = JSON.stringify(model.requests[0]!.messages);
    expect(sent).not.toContain("topsecret12345");
    expect(sent).not.toContain("10.20.30.40");
    expect(sent).not.toContain("sk-1234567890abcdef1234");
    expect(sent).not.toContain("ghp_1234567890abcdefghij1234567890");
    expect(sent).not.toContain("alice@example.com");
    expect(sent).toContain("[token]");
    expect(sent).toContain("[email]");
    expect(sent).toContain("[ip]");

    expect(outcome.reason).not.toContain("alice@example.com");
    expect(outcome.reason).not.toContain("sk-1234567890abcdef1234");
    expect(outcome.failingInput).toContain("Bearer [token]");
  });

  it("tracks changed lines in pure-deletion hunks and ignores no-newline markers", () => {
    const delDiff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,4 +1,3 @@",
      " const a = 1;",
      "-const b = 2;",
      " const c = 3;",
      "\\ No newline at end of file"
    ].join("\n");
    const map = changedLinesFromDiff(delDiff);
    expect([...(map.get("src/a.ts") ?? [])]).toEqual([2]);
  });
});
