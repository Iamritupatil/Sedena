/**
 * Fakes for the item workflow: a scratch repo holding a shop in shop/, a fake Tirion (driven through the real
 * runTirion), a fake test runner, fake GitHub and fake SonarQube. Git, worktrees and Omega checkpoints stay real.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, RunLog } from "../../src/ledger/ledger.ts";
import { execProcess, type Exec } from "../../src/tools/exec.ts";
import type { PullRequest } from "../../src/tools/github.ts";
import type { PullRequestAnalysis, QualityGateStatus, SonarClient, SonarIssue } from "../../src/tools/sonar.ts";
import type { TestRun } from "../../src/tools/tests.ts";
import { runTirion } from "../../src/tools/tirion.ts";
import type { ItemDeps } from "../../src/workflow/item.ts";
import { git, scratchRepo } from "./git-repo.ts";

export const ID = "inc-abc123";
/** Bug A's pattern: the empty guard never fires, so reduce() crashes on an empty array. */
export const BUGGY = ["export function total(lines: number[]) {", "  if (lines.length < 0) return 0;", "  return lines.reduce((a, b) => a + b);", "}", ""].join("\n");
export const SOURCES: Record<string, string> = { "src/cart.ts": BUGGY, "src/checkout.ts": BUGGY, "src/refunds.ts": BUGGY };
export const DIAGNOSIS = { cause: "The empty-cart guard compares length < 0, which is never true.", files: ["src/cart.ts", "../outside.ts"], lines: [{ file: "src/cart.ts", start: 2, end: 3 }] };

export function useOmegaHome(): void {
  process.env["OMEGA_HOME"] ??= mkdtempSync(join(tmpdir(), "sedena-omega-home-"));
}

/** A repo with the app in shop/ (like demo-shop/ in Sedena) and an "installed" node_modules. */
export function setupShop() {
  const repo = scratchRepo("sedena-item-");
  const appDir = join(repo, "shop");
  mkdirSync(join(appDir, "test"), { recursive: true });
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
  for (const [path, text] of Object.entries(SOURCES)) {
    mkdirSync(join(appDir, "src"), { recursive: true });
    writeFileSync(join(appDir, path), text);
  }
  writeFileSync(join(appDir, "test", "shop.test.ts"), "// happy paths\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "shop");
  mkdirSync(join(appDir, "node_modules", "vitest"), { recursive: true });
  writeFileSync(join(appDir, "node_modules", "vitest", "marker.txt"), "installed\n");
  const runsDir = join(repo, "..", "runs");
  return { repo, appDir, runsDir, ledger: new Ledger(runsDir), log: new RunLog(runsDir) };
}

export async function openIncident(ledger: Ledger, id = ID): Promise<void> {
  await ledger.create({
    id,
    kind: "incident",
    state: "open",
    count: 1,
    error: { type: "TypeError", message: "Reduce of empty array with no initial value", stack: "TypeError: Reduce of empty array\n    at total (src/cart.ts:3:17)", url: "/cart/total", service: "shop-api" },
    evidence: { fingerprint: { frames: [{ fn: "total", file: "src/cart.ts", line: 3 }] } }
  });
}

/**
 * What one Tirion build run does: "fix" writes the test and the fix; "cheat" writes the test and hides the crash
 * behind an empty catch; "test-only" writes a test but no fix; "fix-no-test" fixes without a test;
 * "touch-package" fixes and also edits package.json; { exit } fails.
 */
export type Behaviour = "fix" | "cheat" | "test-only" | "fix-no-test" | "touch-package" | { exit: number };

export function fakeTirion(behaviours: Behaviour[] = ["fix"]) {
  const prompts: string[] = [];
  const planPrompts: string[] = [];
  const cwds: string[] = [];
  const exec: Exec = async (command, args, options) => {
    if (command === "git") return execProcess(command, args, options);
    const prompt = options.input ?? "";
    if (args.includes("plan")) {
      planPrompts.push(prompt);
      return { exitCode: 0, stdout: `Here is the diagnosis:\n\`\`\`json\n${JSON.stringify(DIAGNOSIS)}\n\`\`\`\n`, stderr: "" };
    }
    const behaviour = behaviours[prompts.length] ?? behaviours.at(-1)!;
    prompts.push(prompt);
    cwds.push(options.cwd);
    if (typeof behaviour === "object") return { exitCode: behaviour.exit, stdout: "", stderr: "failed" };
    const target = /Diagnosed files: ([^,\n]+)/.exec(prompt)![1]!;
    const testFile = /new file (\S+\.test\.ts)/.exec(prompt)![1]!;
    const write = (path: string, text: string) => writeFileSync(join(options.cwd, path), text);
    if (behaviour !== "fix-no-test") write(testFile, `// targets ${target}\n`);
    if (behaviour === "fix" || behaviour === "fix-no-test" || behaviour === "touch-package") write(target, BUGGY.replace("lines.length < 0", "lines.length === 0"));
    if (behaviour === "cheat") write(target, BUGGY.replace("  return lines.reduce((a, b) => a + b);", "  try {\n    return lines.reduce((a, b) => a + b);\n  } catch {}\n  return 0;"));
    if (behaviour === "touch-package") write("package.json", '{ "name": "shop" }\n');
    return { exitCode: 0, stdout: behaviour === "fix-no-test" ? "No test can show this case without a crash path." : "done", stderr: "" };
  };
  return { run: ((o) => runTirion(o, { exec, bin: "tirion" })) as ItemDeps["runTirion"], prompts, planPrompts, cwds };
}

/**
 * Fake Vitest: a test file "// targets <file>" passes once <file> differs from the original buggy source.
 * Without a file, every test file in test/ runs.
 */
export function fakeTests(calls: Array<{ dir: string; file?: string }> = []): ItemDeps["runTests"] {
  return async (dir: string, file?: string): Promise<TestRun> => {
    calls.push({ dir, ...(file ? { file } : {}) });
    const files = file ? [file] : readdirSync(join(dir, "test")).map((f) => `test/${f}`);
    const failing = files.filter((f) => {
      const target = /targets (\S+)/.exec(readFileSync(join(dir, f), "utf8"))?.[1];
      return target !== undefined && readFileSync(join(dir, target), "utf8") === SOURCES[target];
    });
    return failing.length > 0 ? { passed: false, exitCode: 1, output: `FAIL ${failing.join(", ")}: TypeError: Reduce of empty array` } : { passed: true, exitCode: 0, output: `${files.length} passed` };
  };
}

export function fakeGitHub(existing?: PullRequest) {
  const calls: string[] = [];
  const bodies: string[] = [];
  const branchOf = new Map<number, string>();
  const pulls = new Map<string, PullRequest>();
  let next = 1;
  if (existing) {
    branchOf.set(existing.number, `sedena/${ID}`);
    pulls.set(`sedena/${ID}`, existing);
  }
  const gh: ItemDeps["github"] = {
    pushBranch: async (_cwd, branch) => void calls.push(`push ${branch}`),
    findPullRequest: async (branch) => (calls.push(`find ${branch}`), pulls.get(branch)),
    defaultBranch: async () => "main",
    createPullRequest: async (input) => {
      const number = next++;
      calls.push(`create ${input.head}`);
      bodies.push(input.body);
      branchOf.set(number, input.head);
      const pr = { number, url: `https://github.com/o/shop/pull/${number}`, state: "open" };
      pulls.set(input.head, pr);
      return pr;
    },
    updatePullRequestBody: async (n, body) => (calls.push(`update ${n}`), bodies.push(body), { number: n, url: `https://github.com/o/shop/pull/${n}`, state: "open" }),
    closePullRequest: async (n) => {
      calls.push(`close ${n}`);
      const branch = branchOf.get(n);
      const closed = { number: n, url: `https://github.com/o/shop/pull/${n}`, state: "closed" };
      if (branch) pulls.set(branch, closed);
      return closed;
    }
  };
  return { gh, calls, bodies, branchOf };
}

export function sonarIssue(key: string, file: string, line: number, rule = "typescript:S3981"): SonarIssue {
  return { key, rule, file, line, endLine: line, message: "Collection size is never negative", creationDate: "2026-12-10T08:00:00+0000" };
}

/** Fake SonarQube with a fixed issue list. The PR analysis reports `gate()` for the commit `commitOf(pr)` returns. */
export function fakeSonar(options: { issues: SonarIssue[]; gate?: () => QualityGateStatus; commitOf?: (pr: number) => string | undefined; openOnPr?: SonarIssue[] }) {
  const calls: string[] = [];
  const sonar = {
    issuesForLines: async (file: string, from: number, to: number) => options.issues.filter((i) => i.file === file && i.line! <= to && (i.endLine ?? i.line!) >= from),
    rule: async (key: string) => ({ key, name: "Collection sizes should not be compared to negative values", description: "A size is never negative." }),
    issuesByRule: async (rule: string) => (calls.push(`byRule ${rule}`), options.issues.filter((i) => i.rule === rule)),
    pullRequestAnalysis: async (pr: number): Promise<PullRequestAnalysis | undefined> => {
      const commit = options.commitOf?.(pr);
      return commit ? { qualityGate: options.gate?.() ?? "OK", commit } : undefined;
    },
    issuesOnPullRequest: async (_pr: number, file: string, rule: string) => (options.openOnPr ?? []).filter((i) => i.file === file && i.rule === rule)
  };
  return { sonar: sonar as unknown as SonarClient, calls };
}
