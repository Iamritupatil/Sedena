/**
 * Safe path resolution helpers: rejects null bytes, normalizes with path.resolve,
 * and guarantees child segments stay within their base directory.
 */
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, parse, posix, relative, resolve, win32 } from "node:path";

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

function isSensitiveSystemDir(resolved: string): boolean {
  if (process.platform === "win32") {
    const lower = resolved.toLowerCase();
    const systemDirs = new Set<string>();
    for (const envVar of ["SystemRoot", "WINDIR"]) {
      const val = process.env[envVar]?.trim();
      if (val) systemDirs.add(resolve(val).toLowerCase());
    }
    const driveRoot = parse(resolved).root.toLowerCase();
    if (driveRoot) systemDirs.add(`${driveRoot}windows`);
    for (const sys of systemDirs) {
      if (lower === sys || lower.startsWith(`${sys}\\`) || lower.startsWith(`${sys}/`)) {
        return true;
      }
    }
    return false;
  }
  const posixSystemDirs = ["/etc", "/proc", "/sys", "/dev", "/boot"];
  return posixSystemDirs.some((sys) => resolved === sys || resolved.startsWith(`${sys}/`));
}

/** Validates a root directory (e.g. --runs-dir) against null bytes, traversal, roots, and OS system dirs. */
export function resolveRootDir(rawDir: string): string {
  if (typeof rawDir !== "string" || rawDir.trim().length === 0) {
    throw new Error("directory path must be a non-empty string");
  }
  assertNoNullBytes(rawDir, "directory path");
  if (rawDir.split(/[\\/]+/).some((segment) => segment === "..")) {
    throw new Error(`directory path must not contain '..' segments: ${rawDir}`);
  }

  if (!isAnyAbsolute(rawDir)) {
    return resolveWithin(process.cwd(), rawDir);
  }

  const resolved = resolve(rawDir);
  assertNoNullBytes(resolved, "directory path");
  if (resolved === parse(resolved).root) {
    throw new Error(`directory path cannot be a filesystem root: ${resolved}`);
  }
  if (isSensitiveSystemDir(resolved)) {
    throw new Error(`directory path cannot point inside an OS system directory: ${resolved}`);
  }

  const cwd = resolve(process.cwd());
  const relCwd = relative(cwd, resolved);
  if (relCwd === "" || (!relCwd.startsWith("..") && !isAbsolute(relCwd))) {
    return resolveWithin(cwd, relCwd === "" ? "." : relCwd);
  }

  const tmp = resolve(tmpdir());
  const relTmp = relative(tmp, resolved);
  if (relTmp === "" || (!relTmp.startsWith("..") && !isAbsolute(relTmp))) {
    return resolveWithin(tmp, relTmp === "" ? "." : relTmp);
  }

  return resolveWithin(dirname(resolved), safeBasename(basename(resolved)));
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
