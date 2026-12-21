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

function isAsciiDigits(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function parseStackFrame(line: string): { readonly fn?: string; readonly file: string; readonly line: number } | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("at") || trimmed.length < 3 || !/\s/.test(trimmed[2]!)) return undefined;
  const afterAt = trimmed.slice(2);
  const leadingSpaces = afterAt.length - afterAt.trimStart().length;
  const rest = afterAt.slice(leadingSpaces);
  if (rest.length === 0) return undefined;

  const body = rest.endsWith(")") ? rest.slice(0, -1) : rest;
  const colColon = body.lastIndexOf(":");
  if (colColon === -1 || !isAsciiDigits(body.slice(colColon + 1))) return undefined;
  const lineColon = body.lastIndexOf(":", colColon - 1);
  if (lineColon === -1) return undefined;
  const lineStr = body.slice(lineColon + 1, colColon);
  if (!isAsciiDigits(lineStr)) return undefined;

  const location = body.slice(0, lineColon);
  if (location.length === 0) return undefined;

  if (location.startsWith("(") && location.length > 1 && leadingSpaces >= 2) {
    return { fn: "", file: location.slice(1), line: Number(lineStr) };
  }
  for (let i = 1; i < location.length - 1; i++) {
    if (location[i] === "(" && /\s/.test(location[i - 1]!)) {
      return {
        fn: location.slice(0, i).trim(),
        file: location.slice(i + 1),
        line: Number(lineStr)
      };
    }
  }
  return { file: location, line: Number(lineStr) };
}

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
    const m = parseStackFrame(line);
    if (!m) continue;
    const rel = relativeToApp(m.file, appDir);
    if (!rel) continue;
    frames.push({ fn: m.fn || "<anonymous>", file: rel, line: m.line });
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
