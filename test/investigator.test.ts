import { describe, expect, it } from "vitest";
import { createProviderFromModel } from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import type { RunTirionOptions, TirionResult } from "../src/tools/tirion.ts";
import { omegaInvestigator, parseDiagnosis, tirionInvestigator } from "../src/workflow/investigator.ts";

const D = { cause: "length < 0 is never true", files: ["src/cart.ts"], lines: [{ file: "src/cart.ts", start: 12, end: 12 }] };

describe("parseDiagnosis", () => {
  it("reads plain JSON, the last json fence, or JSON inside prose", () => {
    expect(parseDiagnosis(JSON.stringify(D))).toEqual(D);
    expect(parseDiagnosis(`Plan:\n\`\`\`json\n{"draft": true}\n\`\`\`\nFinal:\n\`\`\`json\n${JSON.stringify(D)}\n\`\`\``)).toEqual(D);
    expect(parseDiagnosis(`The cause is clear. ${JSON.stringify(D)} Done.`)).toEqual(D);
    expect(parseDiagnosis(`\`\`\`json${" ".repeat(20_000)}no-newline\n${JSON.stringify(D)}`)).toEqual(D);
    expect(() => parseDiagnosis(`\`\`\`json${" ".repeat(20_000)}\nunclosed`)).toThrow(/no JSON object/);
  });

  it("rejects answers without JSON or with missing fields", () => {
    expect(() => parseDiagnosis("I could not find it")).toThrow(/no JSON object/);
    expect(() => parseDiagnosis(JSON.stringify({ ...D, cause: "" }))).toThrow(/no cause/);
    expect(() => parseDiagnosis(JSON.stringify({ ...D, files: [] }))).toThrow(/no files/);
    expect(() => parseDiagnosis(JSON.stringify({ ...D, lines: [{ file: "a", start: 0, end: 1 }] }))).toThrow(/lines/);
  });
});

describe("tirionInvestigator", () => {
  const fake = (result: Partial<TirionResult>) => {
    const calls: RunTirionOptions[] = [];
    const run = async (o: RunTirionOptions): Promise<TirionResult> => (calls.push(o), { exitCode: 0, diff: "", output: JSON.stringify(D), durationMs: 1, ...result });
    return { run, calls };
  };

  it("asks Tirion in plan mode in the app folder and parses its answer", async () => {
    const { run, calls } = fake({});
    expect(await tirionInvestigator(run)("Error: TypeError", "/app")).toEqual({ diagnosis: D, via: "tirion" });
    expect(calls[0]).toMatchObject({ cwd: "/app", mode: "plan" });
    expect(calls[0]!.prompt).toContain("You are the Quaestor");
    expect(calls[0]!.prompt).toContain("Error: TypeError");
  });

  it("fails when Tirion fails, edits files, or answers without a diagnosis", async () => {
    await expect(tirionInvestigator(fake({ exitCode: 3 }).run)("p", "/app")).rejects.toThrow(/exited 3/);
    await expect(tirionInvestigator(fake({ diff: "diff --git a/x b/x" }).run)("p", "/app")).rejects.toThrow(/changed files in plan mode/);
    await expect(tirionInvestigator(fake({ output: "no idea" }).run)("p", "/app")).rejects.toThrow(/no JSON object/);
  });
});

describe("omegaInvestigator", () => {
  it("runs an Omega agent with the diagnosis schema", async () => {
    const model = functionModel({ id: "fake:m", respond: () => JSON.stringify(D) });
    const result = await omegaInvestigator(model)("Error: TypeError", "/app");
    expect(result).toMatchObject({ diagnosis: D, via: "omega" });
    expect(JSON.stringify(model.requests[0]!.messages)).toContain("Structured output contract");
  });

  it("builds a Google Gemini provider from google:<model> with GEMINI_API_KEY", () => {
    const provider = createProviderFromModel("google:gemini-2.5-flash", { env: { GEMINI_API_KEY: "test-key" } });
    expect(provider.id).toBe("google:gemini-2.5-flash");
  });
});
