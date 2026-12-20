/**
 * Fingerprint of an error: its type + its message with numbers and ids normalized + the top 3 stack frames
 * from the app's own files. No model is used.
 */
import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";

export interface StackFrame {
  readonly fn: string;
  /** Path relative to the app folder, with forward slashes. */
  readonly file: string;
  readonly line: number;
}

export interface Fingerprint {
  readonly hash: string;
  readonly type: string;
  readonly normalizedMessage: string;
  readonly frames: readonly StackFrame[];
}

/** The error type from the stack's first line ("TypeError: ..."), else "Error". */
export function errorType(stack: string): string {
  return /^\s*([A-Za-z_$][\w$]*(?:Error|Exception))\b/.exec(stack)?.[1] ?? "Error";
}

/** Replaces ids (uuids, long hex, quoted values) and numbers with placeholders. */
export function normalizeMessage(message: string): string {
  return message
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/gi, "<id>")
    .replace(/\b[A-Za-z]+[-_](?=[\w-]*\d)[\w-]+\b/g, "<id>")
    .replace(/\d+(?:\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

const FRAME = /^\s*at\s+(?:(.*?)\s+\()?(.+?):(\d+):\d+\)?\s*$/;

/**
 * The frames whose file lies inside `appDir` and outside node_modules, top first, at most `limit`.
 * Paths are made relative to `appDir`.
 */
export function appFrames(stack: string, appDir: string, limit = 3): StackFrame[] {
  const root = resolve(appDir);
  const frames: StackFrame[] = [];
  for (const line of stack.split(/\r?\n/)) {
    const m = FRAME.exec(line);
    if (!m) continue;
    let file = m[2]!;
    if (file.startsWith("file://")) file = decodeURIComponent(new URL(file).pathname).replace(/^\/([A-Za-z]:)/, "$1");
    if (!isAbsolute(file) || /[\\/]node_modules[\\/]/.test(file)) continue;
    const rel = relative(root, file);
    if (rel.startsWith("..") || isAbsolute(rel)) continue;
    frames.push({ fn: m[1]?.trim() || "<anonymous>", file: rel.replaceAll("\\", "/"), line: Number(m[3]) });
    if (frames.length === limit) break;
  }
  return frames;
}

export function fingerprint(message: string, stack: string, appDir: string): Fingerprint {
  const type = errorType(stack);
  const normalizedMessage = normalizeMessage(message);
  const frames = appFrames(stack, appDir);
  const key = [type, normalizedMessage, ...frames.map((f) => `${f.fn} ${f.file}:${f.line}`)].join("\n");
  return { hash: createHash("sha256").update(key).digest("hex"), type, normalizedMessage, frames };
}
