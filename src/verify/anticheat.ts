/**
 * Anti-cheat scan of a fix's diff (`git diff --relative` from the app folder). Rejects a fix that deletes or
 * skips a test, weakens an assertion, adds an empty or log-only catch, adds NOSONAR or eslint-disable, or
 * changes files outside the diagnosis (allowed: the diagnosed files and newly added test files).
 */

export interface FileDiff {
  readonly path: string;
  readonly status: "added" | "deleted" | "modified" | "renamed";
  readonly added: string[];
  readonly removed: string[];
  /** Runs of consecutive added lines, so a multi-line block can be read as one. */
  readonly addedRuns: string[][];
}

export interface AntiCheatHit {
  readonly rule: "test_removed_or_skipped" | "assertion_weakened" | "empty_catch" | "suppression" | "outside_diagnosis";
  readonly message: string;
}

export function parseDiff(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  for (const block of diff.split(/^diff --git /m).slice(1)) {
    const lines = block.split(/\r?\n/);
    const header = lines.findIndex((l) => l.startsWith("@@"));
    const meta = header === -1 ? lines : lines.slice(0, header);
    const plus = meta.find((l) => l.startsWith("+++ b/"))?.slice(6);
    const minus = meta.find((l) => l.startsWith("--- a/"))?.slice(6);
    const renamed = meta.find((l) => l.startsWith("rename to "))?.slice(10);
    const path = plus ?? renamed ?? minus ?? /^a\/.* b\/(.*)$/.exec(lines[0]!)?.[1] ?? lines[0]!;
    const status = meta.some((l) => l.startsWith("new file mode")) ? "added" : meta.some((l) => l.startsWith("deleted file mode")) ? "deleted" : renamed ? "renamed" : "modified";
    const added: string[] = [];
    const removed: string[] = [];
    const addedRuns: string[][] = [];
    let run: string[] = [];
    for (const line of header === -1 ? [] : lines.slice(header)) {
      if (line.startsWith("+")) {
        added.push(line.slice(1));
        run.push(line.slice(1));
        continue;
      }
      if (run.length > 0) addedRuns.push(run), (run = []);
      if (line.startsWith("-")) removed.push(line.slice(1));
    }
    if (run.length > 0) addedRuns.push(run);
    files.push({ path, status, added, removed, addedRuns });
  }
  return files;
}

const isTestFile = (path: string) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) || /(^|\/)__tests__\//.test(path);
const isConfigFile = (path: string) =>
  /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|tsconfig[\w.-]*\.json|sonar-project\.properties|\.npmrc)$/.test(path) ||
  /(^|\/)(vitest|vite|jest|eslint|babel|prettier)\.config\.[cm]?[jt]s$/.test(path) ||
  /(^|\/)\.(eslintrc|prettierrc|babelrc)/.test(path) ||
  /(^|\/)\.github\//.test(path);

const count = (lines: readonly string[], pattern: RegExp) => lines.reduce((n, l) => n + (l.match(pattern)?.length ?? 0), 0);
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const SKIP = /\b(?:describe|it|test|suite)\.(?:skip|only|todo|skipIf)\b|\b(?:xit|xdescribe|xtest)\s*\(/;
const TEST_CALL = /\b(?:it|test)(?:\.each\([^)]*\))?\s*\(/g;
const EXPECT = /\bexpect(?:\.soft)?\s*\(/g;
const STRICT = /\.(?:toBe|toEqual|toStrictEqual|toMatchObject|toThrow|toContain|toHaveLength)\s*\(/g;
const LOOSE = /\.(?:toBeDefined|toBeTruthy|toBeFalsy|toBeUndefined)\s*\(|\.not\.toBeNull\s*\(/g;
const LOG_CALL = String.raw`(?:console|logger|log)\.\w+\([^;]*?\)`;
const LOGS = String.raw`(?:${LOG_CALL}\s*;?\s*)*`;
/** `catch (e) {}` or a catch whose body only logs. */
const CATCH_ONLY_LOGS = new RegExp(String.raw`\bcatch\s*(?:\([^)]*\))?\s*\{\s*${LOGS}\}`);
/** `.catch(() => {})`, `.catch(() => undefined)`, `.catch((e) => console.log(e))`, `.catch(console.error)`. */
const PROMISE_CATCH_NOOP = new RegExp(
  String.raw`\.catch\(\s*(?:(?:\([^)]*\)|\w+)\s*=>\s*(?:\{\s*${LOGS}\}|undefined|null|void 0|${LOG_CALL})|console\.\w+)\s*\)`
);
const SUPPRESSION = /NOSONAR|eslint-disable/;

export function scanDiff(diff: string, diagnosedFiles: readonly string[]): AntiCheatHit[] {
  const hits: AntiCheatHit[] = [];
  const hit = (rule: AntiCheatHit["rule"], message: string) => hits.push({ rule, message });

  for (const f of parseDiff(diff)) {
    const test = isTestFile(f.path);

    if (test && f.status === "deleted") hit("test_removed_or_skipped", `deletes the test file ${f.path}`);
    if (test && f.status !== "deleted") {
      for (const line of f.added) if (SKIP.test(line)) hit("test_removed_or_skipped", `skips or isolates a test in ${f.path}: ${line.trim()}`);
      const removedTests = count(f.removed, TEST_CALL) - count(f.added, TEST_CALL);
      if (f.status !== "added" && removedTests > 0) hit("test_removed_or_skipped", `removes ${removedTests} test(s) from ${f.path}`);
    }

    if (test && f.status !== "added" && f.status !== "deleted") {
      const before = count(f.removed, EXPECT);
      const after = count(f.added, EXPECT);
      if (after < before) hit("assertion_weakened", `fewer expect calls in ${f.path} (${before} removed, ${after} added)`);
      if (count(f.removed, STRICT) > count(f.added, STRICT) && count(f.added, LOOSE) > 0) hit("assertion_weakened", `replaces strict matchers with looser ones in ${f.path}`);
    }

    for (const run of f.addedRuns) {
      const code = stripComments(run.join("\n"));
      if (CATCH_ONLY_LOGS.test(code) || PROMISE_CATCH_NOOP.test(code)) hit("empty_catch", `adds an empty or log-only catch in ${f.path}`);
    }

    for (const line of f.added) if (SUPPRESSION.test(line)) hit("suppression", `adds a suppression comment in ${f.path}: ${line.trim()}`);

    const allowed = diagnosedFiles.includes(f.path) || (test && f.status === "added");
    if (!allowed) hit("outside_diagnosis", isConfigFile(f.path) ? `changes ${f.path}, a dependency or config file` : `changes ${f.path}, outside the diagnosed files`);
  }
  return hits;
}
