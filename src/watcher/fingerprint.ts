/**
 * Fingerprint of an error: its type + its message with numbers and ids normalized + the top 3 stack frames
 * from the app's own files. No model is used.
 */
import { createHash } from "node:crypto";
import { isAbsolute, posix, relative, resolve, win32 } from "node:path";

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
const isWinAbs = (p: string) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
const isOutside = (rel: string) => rel === "" || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\");

function relativeToApp(rawFile: string, appDir: string): string | undefined {
  let file = rawFile;
  if (file.startsWith("file://")) {
    file = decodeURIComponent(new URL(file).pathname).replace(/^\/([A-Za-z]:)/, "$1");
  }
  if (/[\\/]node_modules[\\/]/.test(file)) return undefined;

  if (isWinAbs(appDir)) {
    if (!isWinAbs(file)) return undefined;
    const root = win32.resolve(appDir);
    const rel = win32.relative(root, win32.resolve(file));
    if (isOutside(rel) || win32.isAbsolute(rel)) return undefined;
    return rel.replaceAll("\\", "/");
  }

  if (isWinAbs(file)) return undefined;
  const pathApi = appDir.startsWith("/") ? posix : { isAbsolute, relative, resolve };
  if (!pathApi.isAbsolute(file)) return undefined;
  const rel = pathApi.relative(pathApi.resolve(appDir), pathApi.resolve(file));
  if (isOutside(rel) || pathApi.isAbsolute(rel)) return undefined;
  return rel.replaceAll("\\", "/");
}

/**
 * The frames whose file lies inside `appDir` and outside node_modules, top first, at most `limit`.
 * Paths are made relative to `appDir`.
 */
export function appFrames(stack: string, appDir: string, limit = 3): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const line of stack.split(/\r?\n/)) {
    const m = FRAME.exec(line);
    if (!m) continue;
    const rel = relativeToApp(m[2]!, appDir);
    if (!rel) continue;
    frames.push({ fn: m[1]?.trim() || "<anonymous>", file: rel, line: Number(m[3]) });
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
