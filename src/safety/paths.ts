/**
 * Safe path resolution helpers: rejects null bytes, normalizes with path.resolve,
 * and guarantees child segments stay within their base directory.
 */
import { basename, dirname, isAbsolute, posix, relative, resolve, win32 } from "node:path";

function assertNoNullBytes(value: string, label: string): void {
  if (value.includes("\0")) {
    throw new Error(`${label} contains a null byte`);
  }
}

function isAnyAbsolute(segment: string): boolean {
  return isAbsolute(segment) || posix.isAbsolute(segment) || win32.isAbsolute(segment);
}

/** Validates a single filename segment (no separators, no "." / "..", no null bytes). */
export function safeBasename(name: string): string {
  if (typeof name !== "string" || name.length === 0) {
    throw new Error("filename must be a non-empty string");
  }
  assertNoNullBytes(name, "filename");
  if (name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
    throw new Error(`unsafe filename: ${name}`);
  }
  return name;
}

/** Validates a root directory (e.g. --runs-dir) against null bytes and resolves it cleanly. */
export function resolveRootDir(dir: string): string {
  if (typeof dir !== "string" || dir.trim().length === 0) {
    throw new Error("directory path must be a non-empty string");
  }
  assertNoNullBytes(dir, "directory path");
  const resolved = resolve(dir);
  assertNoNullBytes(resolved, "directory path");
  const parent = dirname(resolved);
  const name = basename(resolved);
  if (name && resolved !== parent) {
    return resolveWithin(parent, name);
  }
  return resolved;
}

/** Resolves `segments` inside `baseDir`, rejecting null bytes, absolute segments, and traversal outside `baseDir`. */
export function resolveWithin(baseDir: string, ...segments: string[]): string {
  if (typeof baseDir !== "string" || baseDir.trim().length === 0) {
    throw new Error("base directory must be a non-empty string");
  }
  assertNoNullBytes(baseDir, "base directory");
  const resolvedBase = resolve(baseDir);

  for (const segment of segments) {
    if (typeof segment !== "string" || segment.length === 0) {
      throw new Error("path segment must be a non-empty string");
    }
    assertNoNullBytes(segment, "path segment");
    if (isAnyAbsolute(segment)) {
      throw new Error(`path segment must be relative: ${segment}`);
    }
  }

  const target = resolve(resolvedBase, ...segments);
  const rel = relative(resolvedBase, target);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`path escapes base directory: ${segments.join("/")}`);
  }
  return target;
}

/** Resolves a verified directory entry against `entries` returned by `readdir`. */
export function resolveDirEntry(baseDir: string, entryName: string, entries: readonly string[]): string {
  const matched = entries.find((entry) => entry === entryName);
  if (matched === undefined) {
    throw new Error(`directory entry not found: ${entryName}`);
  }
  return resolveWithin(baseDir, safeBasename(matched));
}
