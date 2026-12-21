/**
 * The Investigator (Quaestor): turns a masked error plus the source around it into `{ cause, files, lines }`.
 *
 * Two ways to ask, same prompt and same answer shape:
 * - `omegaInvestigator`: an Omega agent on OMEGA_MODEL (needs the vendor's API key).
 * - `tirionInvestigator`: Tirion headless in read-only plan mode through `runTirion`, its answer parsed here.
 *   Used when no model key is configured.
 */
import { agent, createOmega, type JsonObject, type ModelProvider, type ModelUsage } from "@future-agi/omega-core";
import type { RunTirionOptions, TirionResult } from "../tools/tirion.ts";

export interface Diagnosis {
  readonly cause: string;
  /** Paths relative to the app folder. */
  readonly files: string[];
  readonly lines: Array<{ file: string; start: number; end: number }>;
}

export interface Investigation {
  readonly diagnosis: Diagnosis;
  readonly via: "omega" | "tirion";
  readonly model?: string;
  readonly usage?: ModelUsage | null;
}

/** Asks for a diagnosis. `appDir` is the app folder the paths are relative to. */
export type Investigator = (prompt: string, appDir: string) => Promise<Investigation>;

export const DIAGNOSIS_SCHEMA: JsonObject = {
  type: "object",
  additionalProperties: false,
  required: ["cause", "files", "lines"],
  properties: {
    cause: { type: "string", minLength: 1 },
    files: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["file", "start", "end"],
        properties: { file: { type: "string" }, start: { type: "integer", minimum: 1 }, end: { type: "integer", minimum: 1 } }
      }
    }
  }
};

export const INVESTIGATOR_INSTRUCTIONS = [
  "You are the Quaestor, the investigator of a night-shift bug fixer.",
  "You get a production error (personal data already masked) and the source around its stack frames.",
  "Find the root cause: the line that is wrong, which is often above the line that crashed.",
  "Answer only with JSON: cause (one or two sentences), files (paths relative to the app folder, as in the frames) and",
  "lines (the line ranges that hold the bug: file, start, end)."
].join(" ");

const isLine = (l: unknown): l is Diagnosis["lines"][number] => {
  const v = l as Record<string, unknown> | null;
  return typeof v?.["file"] === "string" && Number.isInteger(v["start"]) && Number.isInteger(v["end"]) && (v["start"] as number) >= 1 && (v["end"] as number) >= 1;
};

function extractJsonFences(text: string): string[] {
  const blocks: string[] = [];
  let pos = 0;
  while (pos < text.length) {
    const open = text.indexOf("```", pos);
    if (open === -1) break;
    let cursor = open + 3;
    if (text.startsWith("json", cursor)) cursor += 4;
    while (cursor < text.length && text[cursor] !== "\n" && /\s/.test(text[cursor]!)) {
      cursor++;
    }
    if (cursor >= text.length || text[cursor] !== "\n") {
      pos = cursor;
      continue;
    }
    const contentStart = cursor + 1;
    const close = text.indexOf("```", contentStart);
    if (close === -1) break;
    const block = text.slice(contentStart, close);
    if (block.trim().startsWith("{")) blocks.push(block);
    pos = close + 3;
  }
  return blocks;
}

/** Reads a diagnosis from a free-text answer: the last ```json block, else the outermost {...}. Throws with the reason. */
export function parseDiagnosis(text: string): Diagnosis {
  const fenced = extractJsonFences(text);
  const candidate = fenced.at(-1) ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  let value: unknown;
  try {
    value = JSON.parse(candidate);
  } catch {
    throw new Error(`the investigator's answer holds no JSON object: ${text.slice(0, 300)}`);
  }
  const v = value as Record<string, unknown>;
  const files = v["files"];
  const lines = v["lines"];
  if (typeof v["cause"] !== "string" || v["cause"].trim() === "") throw new Error("the investigator's answer has no cause");
  if (!Array.isArray(files) || files.length === 0 || !files.every((f) => typeof f === "string" && f !== "")) throw new Error("the investigator's answer has no files");
  if (!Array.isArray(lines) || !lines.every(isLine)) throw new Error("the investigator's lines must be [{ file, start, end }]");
  return { cause: v["cause"], files, lines: lines.map((l) => ({ file: l.file, start: l.start, end: l.end })) };
}

export function omegaInvestigator(model: ModelProvider): Investigator {
  const investigator = agent({ id: "investigator", name: "Quaestor", instructions: INVESTIGATOR_INSTRUCTIONS, model: model.id });
  const app = createOmega({ providers: [model], agents: [investigator] });
  return async (prompt) => {
    const answer = await app.runJson<Diagnosis>("investigator", prompt, { output: DIAGNOSIS_SCHEMA, maxRepairs: 1 });
    return { diagnosis: parseDiagnosis(JSON.stringify(answer.value)), via: "omega", model: model.id, usage: answer.usage ?? null };
  };
}

export function tirionInvestigator(runTirion: (options: RunTirionOptions) => Promise<TirionResult>): Investigator {
  return async (prompt, appDir) => {
    const result = await runTirion({ cwd: appDir, mode: "plan", prompt: `${INVESTIGATOR_INSTRUCTIONS}\nDo not change any file.\n\n${prompt}` });
    if (result.exitCode !== 0) throw new Error(`Tirion (plan mode) exited ${result.exitCode}: ${result.output.slice(-300)}`);
    if (result.diff !== "") throw new Error("Tirion changed files in plan mode; the investigation is discarded");
    return { diagnosis: parseDiagnosis(result.output), via: "tirion" };
  };
}
