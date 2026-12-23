/**
 * Second-opinion reviewer for the Verifier (Censor): an Omega agent with id "reviewer" on OMEGA_MODEL that can only
 * object or stay silent ("not_checked"), never approve or override a failed check.
 */
import { agent, createOmega, type JsonObject, type ModelProvider, type ModelUsage } from "@future-agi/omega-core";
import { scrub } from "../safety/scrub.ts";
import type { SonarLookup } from "../tools/sonar.ts";
import type { Diagnosis } from "../workflow/investigator.ts";

export type ReviewStatus = "ok" | "object" | "not_checked";

export interface ReviewInput {
  readonly kind: "incident" | "sweep";
  readonly error?: {
    readonly type: string;
    readonly message: string;
    readonly url?: string;
    readonly stack?: string;
  };
  readonly sonar: SonarLookup;
  readonly diagnosis: Diagnosis;
  readonly diff: string;
  readonly appPath?: string;
}

export interface ReviewOutcome {
  readonly status: ReviewStatus;
  readonly reason: string;
  readonly file?: string;
  readonly line?: number;
  readonly failingInput?: string;
  readonly model?: string;
  readonly usage?: ModelUsage | null;
}

export interface RawReviewAnswer {
  readonly verdict: "ok" | "object";
  readonly reason: string;
  readonly file: string | null;
  readonly line: number | null;
  readonly failingInput: string | null;
}

export type Reviewer = (input: ReviewInput) => Promise<ReviewOutcome>;

export const REVIEW_SCHEMA: JsonObject = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "reason", "file", "line", "failingInput"],
  properties: {
    verdict: { type: "string", enum: ["ok", "object"] },
    reason: { type: "string" },
    file: { type: ["string", "null"] },
    line: { type: ["integer", "null"] },
    failingInput: { type: ["string", "null"] }
  }
};

export const REVIEWER_INSTRUCTIONS = [
  "You are the second-opinion reviewer for Sedena's Verifier (Censor).",
  "Answer one question only: does this fix the real cause, or only hide the crash?",
  "You cannot approve, pass, or merge anything; you can only say no when a real flaw remains, or say ok when you have no concrete objection.",
  "Do not object on style, formatting, naming, or hypothetical concerns.",
  "Only set verdict to \"object\" if you name a specific changed line in the diff (file and 1-based new-file line number from the @@ hunk header) AND a concrete failingInput that still goes wrong on that changed code.",
  "Otherwise set verdict to \"ok\", with file: null, line: null, failingInput: null, and a brief reason.",
  "Answer only with JSON matching { verdict, reason, file, line, failingInput }."
].join(" ");

const normalizePath = (file: string) =>
  file
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:[ab]\/|\.\/)/, "");

/** Collects 1-based changed line numbers per file from a unified git diff. */
export function changedLinesFromDiff(diff: string): Map<string, Set<number>> {
  const byFile = new Map<string, Set<number>>();
  for (const block of diff.split(/^diff --git /m).slice(1)) {
    const lines = block.split(/\r?\n/);
    const firstHunk = lines.findIndex((l) => l.startsWith("@@"));
    const meta = firstHunk === -1 ? lines : lines.slice(0, firstHunk);
    const plus = meta.find((l) => l.startsWith("+++ "))?.slice(4);
    const minus = meta.find((l) => l.startsWith("--- "))?.slice(4);
    const renamed = meta.find((l) => l.startsWith("rename to "))?.slice(10);
    const rawPath = plus && plus !== "/dev/null" ? plus : (renamed ?? (minus && minus !== "/dev/null" ? minus : undefined));
    const filePath = rawPath ? normalizePath(rawPath) : normalizePath(/^a\/.* b\/(.*)$/.exec(lines[0] ?? "")?.[1] ?? "");
    if (!filePath || firstHunk === -1) continue;

    let set = byFile.get(filePath);
    if (!set) {
      set = new Set<number>();
      byFile.set(filePath, set);
    }

    let newLine = 0;
    let inHunk = false;
    let pendingDeletion: number | undefined;
    const flushPendingDeletion = () => {
      if (pendingDeletion !== undefined) {
        set!.add(Math.max(1, pendingDeletion));
        pendingDeletion = undefined;
      }
    };

    for (const line of lines.slice(firstHunk)) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (hunk) {
        flushPendingDeletion();
        newLine = Number(hunk[1]);
        inHunk = true;
        continue;
      }
      if (!inHunk) continue;
      if (line.startsWith("+")) {
        set.add(newLine);
        pendingDeletion = undefined;
        newLine++;
      } else if (line.startsWith("-")) {
        pendingDeletion ??= newLine;
      } else if (line.startsWith("\\")) {
        // "\ No newline at end of file" does not advance line numbers.
      } else {
        flushPendingDeletion();
        newLine++;
      }
    }
    flushPendingDeletion();
  }
  return byFile;
}

function matchChangedFile(changed: Map<string, Set<number>>, file: string, appPath?: string): { path: string; lines: Set<number> } | undefined {
  const norm = normalizePath(file);
  const direct = changed.get(norm);
  if (direct) return { path: norm, lines: direct };
  if (appPath) {
    const prefix = appPath.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
    if (prefix) {
      const withPrefix = `${prefix}/${norm}`;
      const prefixed = changed.get(withPrefix);
      if (prefixed) return { path: withPrefix, lines: prefixed };
      if (norm.startsWith(`${prefix}/`)) {
        const stripped = norm.slice(prefix.length + 1);
        const unprefixed = changed.get(stripped);
        if (unprefixed) return { path: stripped, lines: unprefixed };
      }
    }
  }
  return undefined;
}

const NON_CONCRETE_INPUT = /^(?:none|n\/?a|unknown|tbd|unspecified|varies|any|some input|bad input|invalid input|edge case)\.?$/i;

function isConcreteInput(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !NON_CONCRETE_INPUT.test(trimmed);
}

/** Formats the reviewer's input and masks secrets/PII before sending it to the model. */
export function buildReviewPrompt(input: ReviewInput): string {
  const parts: string[] = [];
  if (input.error) {
    parts.push(
      `Error: ${input.error.type}: ${input.error.message}`,
      `Request: ${input.error.url ?? "unknown"}`,
      "Stack:",
      (input.error.stack ?? "").split(/\r?\n/).slice(0, 12).join("\n"),
      ""
    );
  }
  if (input.sonar.status === "found") {
    parts.push(
      `SonarQube issue: ${input.sonar.issueKey}, rule ${input.sonar.ruleKey} in ${input.sonar.file}: ${input.sonar.message}`,
      ...(input.sonar.rule ? [`Rule "${input.sonar.rule.name}": ${input.sonar.rule.description.slice(0, 1500)}`] : []),
      ""
    );
  } else {
    parts.push(`SonarQube: not_checked (${input.sonar.reason})`, "");
  }
  parts.push(
    `Diagnosis: ${input.diagnosis.cause}`,
    `Diagnosed files: ${input.diagnosis.files.join(", ")}`,
    `Diagnosed lines: ${input.diagnosis.lines.map((l) => `${l.file}:${l.start}-${l.end}`).join(", ") || "none given"}`,
    "",
    "Fix diff (including new test):",
    input.diff.slice(0, 30_000)
  );
  return scrub(parts.join("\n"));
}

/** Validates an Omega reviewer answer. Weak or invalid objections become "not_checked" and never block. */
export function validateReviewAnswer(raw: unknown, input: ReviewInput): ReviewOutcome {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { status: "not_checked", reason: "invalid reviewer answer" };
  }
  const ans = raw as Record<string, unknown>;
  const verdict = ans["verdict"];
  if (verdict === "ok") {
    const reason = typeof ans["reason"] === "string" && ans["reason"].trim() ? ans["reason"].trim() : "no objection";
    return { status: "ok", reason: scrub(reason) };
  }
  if (verdict !== "object") {
    return { status: "not_checked", reason: "invalid reviewer verdict" };
  }
  const reason = typeof ans["reason"] === "string" ? ans["reason"].trim() : "";
  if (!reason) {
    return { status: "not_checked", reason: "weak objection ignored: missing reason" };
  }
  const file = typeof ans["file"] === "string" ? ans["file"].trim() : "";
  const line = ans["line"];
  if (!file || typeof line !== "number" || !Number.isInteger(line) || line < 1) {
    return { status: "not_checked", reason: "weak objection ignored: missing changed file or line" };
  }
  const changed = changedLinesFromDiff(input.diff);
  const match = matchChangedFile(changed, file, input.appPath);
  if (!match || !match.lines.has(line)) {
    return { status: "not_checked", reason: scrub(`weak objection ignored: ${normalizePath(file)}:${line} is not a changed line in the diff`) };
  }
  if (!isConcreteInput(ans["failingInput"])) {
    return { status: "not_checked", reason: "weak objection ignored: missing concrete failingInput" };
  }
  return {
    status: "object",
    reason: scrub(reason),
    file: scrub(match.path),
    line,
    failingInput: scrub(ans["failingInput"].trim())
  };
}

/** Creates an Omega reviewer using `OMEGA_MODEL`. Without a model, returns "not_checked" and never blocks. */
export function omegaReviewer(model?: ModelProvider): Reviewer {
  if (!model) {
    return async () => ({ status: "not_checked", reason: "no model configured" });
  }
  return async (input) => {
    const prompt = buildReviewPrompt(input);
    try {
      const reviewer = agent({ id: "reviewer", name: "Censor", instructions: REVIEWER_INSTRUCTIONS, model: model.id });
      const app = createOmega({ providers: [model], agents: [reviewer] });
      const answer = await app.runJson<RawReviewAnswer>("reviewer", prompt, { output: REVIEW_SCHEMA, maxRepairs: 1 });
      const outcome = validateReviewAnswer(answer.value, input);
      return {
        ...outcome,
        model: model.id,
        usage: answer.usage ?? null
      };
    } catch (err) {
      return {
        status: "not_checked",
        reason: scrub(`reviewer error: ${(err as Error).message}`),
        model: model.id
      };
    }
  };
}
