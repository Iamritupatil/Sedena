/**
 * Self-contained local world for scripts/pull-the-plug.{ps1,sh} and scripts/judge-demo.{ps1,sh}:
 * - a temporary bare git remote + watched shop repo with bug A and two siblings,
 * - a local mock GitHub API + SonarQube API server that counts every PR creation and rule lookup,
 * - a fake Tirion script (run through real runTirion via TIRION_BIN) and fake Vitest script.
 *
 * Writes <dir>/world.json and runs until SIGTERM / SIGINT (or stdin closes).
 */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { dir: { type: "string" }, "delay-gate-pr": { type: "string", default: "3" } } });
const root = values.dir ? values.dir : mkdtempSync(join(tmpdir(), "sedena-plug-"));
const delayPr = Number(values["delay-gate-pr"]);
mkdirSync(root, { recursive: true });

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "sedena", GIT_AUTHOR_EMAIL: "sedena@localhost", GIT_COMMITTER_NAME: "sedena", GIT_COMMITTER_EMAIL: "sedena@localhost" }
  }).trim();

const bare = join(root, "remote.git");
const repo = join(root, "repo");
const shopDir = join(repo, "shop");
const omegaHome = join(root, "omega-home");
const runsDir = join(root, "runs");
const stateFile = join(root, "world-state.json");
const tirionLog = join(root, "tirion-calls.jsonl");
mkdirSync(omegaHome, { recursive: true });
mkdirSync(runsDir, { recursive: true });

execFileSync("git", ["init", "-q", "--bare", bare]);
execFileSync("git", ["init", "-q", "-b", "main", repo]);
git(repo, "config", "core.autocrlf", "false");
writeFileSync(join(repo, ".gitignore"), "node_modules/\n");

const BUGGY = (fn: string) => [`export function ${fn}(lines: number[]) {`, "  if (lines.length < 0) return 0;", "  return lines.reduce((a, b) => a + b);", "}", ""].join("\n");
mkdirSync(join(shopDir, "src", "routes"), { recursive: true });
mkdirSync(join(shopDir, "test"), { recursive: true });
writeFileSync(join(shopDir, "src", "routes", "cart.ts"), BUGGY("total"));
writeFileSync(join(shopDir, "src", "routes", "checkout.ts"), BUGGY("checkoutTotal"));
writeFileSync(join(shopDir, "src", "routes", "refunds.ts"), BUGGY("refundTotal"));
writeFileSync(join(shopDir, "test", "shop.test.ts"), "// happy paths\n");
git(repo, "add", "-A");
git(repo, "commit", "-q", "-m", "init shop");
git(repo, "remote", "add", "origin", bare);
git(repo, "push", "-q", "origin", "main");

// Fake Vitest in shop/node_modules/vitest/vitest.mjs (gitignored).
mkdirSync(join(shopDir, "node_modules", "vitest"), { recursive: true });
writeFileSync(
  join(shopDir, "node_modules", "vitest", "vitest.mjs"),
  [
    'import { readFileSync, readdirSync } from "node:fs";',
    'const arg = process.argv[3];',
    'const files = arg ? [arg] : readdirSync("test").map((f) => `test/${f}`);',
    'for (const f of files) {',
    '  const target = /targets (\\S+)/.exec(readFileSync(f, "utf8"))?.[1];',
    '  if (target && readFileSync(target, "utf8").includes("lines.length < 0")) {',
    '    console.error(`FAIL ${f}: TypeError: Reduce of empty array`);',
    '    process.exit(1);',
    '  }',
    '}',
    'console.log(`${files.length} passed`);'
  ].join("\n")
);

// Fake Tirion (.mjs run through process.execPath by src/tools/tirion.ts).
const tirionBin = join(root, "fake-tirion.mjs");
writeFileSync(
  tirionBin,
  [
    'import { appendFileSync, readFileSync, writeFileSync } from "node:fs";',
    'const args = process.argv.slice(2);',
    'const mode = args[args.indexOf("--mode") + 1] ?? "build";',
    'const cwd = args[args.indexOf("--cd") + 1];',
    'const prompt = readFileSync(0, "utf8");',
    `const log = ${JSON.stringify(tirionLog)};`,
    'if (mode === "plan") {',
    '  appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), mode, cwd }) + "\\n");',
    '  console.log(JSON.stringify({ cause: "lines.length < 0 is never true", files: ["src/routes/cart.ts"], lines: [{ file: "src/routes/cart.ts", start: 2, end: 3 }] }));',
    '  process.exit(0);',
    '}',
    'const target = /Diagnosed files: ([^,\\n]+)/.exec(prompt)?.[1];',
    'const testFile = /new file (\\S+\\.test\\.ts)/.exec(prompt)?.[1];',
    'appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), mode, cwd, target, testFile }) + "\\n");',
    'if (testFile) writeFileSync(`${cwd}/${testFile}`, `// targets ${target}\\n`);',
    'if (target) writeFileSync(`${cwd}/${target}`, readFileSync(`${cwd}/${target}`, "utf8").replace("lines.length < 0", "lines.length === 0"));',
    'console.log("done");'
  ].join("\n")
);

interface WorldState {
  pulls: Array<{ number: number; head: string; base: string; title: string; body: string; state: string; html_url: string }>;
  updates: number[];
  closes: number[];
  gatePolls: Record<string, number>;
}
const state: WorldState = { pulls: [], updates: [], closes: [], gatePolls: {} };
const saveState = () => writeFileSync(stateFile, JSON.stringify(state, null, 2));
saveState();

const ISSUES = [
  { key: "AX1", rule: "typescript:S3981", component: "org_shop:src/routes/cart.ts", line: 2, textRange: { startLine: 2, endLine: 2 }, message: "length is always >= 0", creationDate: "2026-12-10T08:00:00+0000" },
  { key: "AX2", rule: "typescript:S3981", component: "org_shop:src/routes/checkout.ts", line: 2, textRange: { startLine: 2, endLine: 2 }, message: "length is always >= 0", creationDate: "2026-12-10T08:00:00+0000" },
  { key: "AX3", rule: "typescript:S3981", component: "org_shop:src/routes/refunds.ts", line: 2, textRange: { startLine: 2, endLine: 2 }, message: "length is always >= 0", creationDate: "2026-12-10T08:00:00+0000" }
];

const readJson = (req: import("node:http").IncomingMessage) =>
  new Promise<Record<string, unknown>>((resolve) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c));
    req.on("end", () => resolve(body ? (JSON.parse(body) as Record<string, unknown>) : {}));
  });

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

  if (url.pathname === "/api/issues/search") {
    if (url.searchParams.get("pullRequest")) return json(200, { issues: [] });
    const comp = url.searchParams.get("componentKeys") ?? "";
    const rule = url.searchParams.get("rules");
    const filtered = ISSUES.filter((i) => (!rule || i.rule === rule) && (comp === "org_shop" || i.component === comp));
    return json(200, { issues: filtered });
  }
  if (url.pathname === "/api/rules/show") {
    return json(200, { rule: { key: "typescript:S3981", name: "Collection sizes should not be negative", htmlDesc: "<p>Size is always &gt;= 0.</p>" } });
  }
  if (url.pathname === "/api/project_pull_requests/list") {
    const pullRequests = state.pulls.map((p) => {
      const n = (state.gatePolls[String(p.number)] = (state.gatePolls[String(p.number)] ?? 0) + 1);
      // On the target PR (e.g. #3, sweep-2), answer NONE on the first poll so Sedena pauses in checking_gate
      // long enough for pull-the-plug to kill it; the restart's first poll then gets OK immediately.
      const gate = delayPr > 0 && p.number === delayPr && n === 1 ? "NONE" : "OK";
      const sha = git(bare, "rev-parse", `refs/heads/${p.head}`);
      return { key: String(p.number), status: { qualityGateStatus: gate }, commit: { sha } };
    });
    return json(200, { pullRequests });
  }
  if (req.method === "GET" && url.pathname === "/repos/o/shop") return json(200, { default_branch: "main" });
  if (req.method === "GET" && url.pathname === "/repos/o/shop/pulls") {
    const head = (url.searchParams.get("head") ?? "").replace(/^o:/, "");
    return json(200, state.pulls.filter((p) => p.head === head));
  }
  if (req.method === "POST" && url.pathname === "/repos/o/shop/pulls") {
    const body = await readJson(req);
    const number = state.pulls.length + 1;
    const pr = {
      number,
      head: String(body["head"]),
      base: String(body["base"]),
      title: String(body["title"]),
      body: String(body["body"]),
      state: "open",
      html_url: `https://github.com/o/shop/pull/${number}`
    };
    state.pulls.push(pr);
    saveState();
    return json(201, pr);
  }
  if (req.method === "PATCH" && url.pathname.startsWith("/repos/o/shop/pulls/")) {
    const number = Number(url.pathname.split("/").at(-1));
    const body = await readJson(req);
    const pr = state.pulls.find((p) => p.number === number);
    if (!pr) return json(404, { message: "not found" });
    if (body["state"] === "closed") {
      pr.state = "closed";
      state.closes.push(number);
    } else {
      if (typeof body["body"] === "string") pr.body = body["body"];
      state.updates.push(number);
    }
    saveState();
    return json(200, pr);
  }
  json(404, { error: url.pathname });
});

await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const port = (server.address() as import("node:net").AddressInfo).port;
const baseUrl = `http://127.0.0.1:${port}`;

// Pick a free port for Sedena's ingest server so back-to-back runs never collide.
const probe = createServer();
await new Promise<void>((ok) => probe.listen(0, "127.0.0.1", ok));
const ingestPort = (probe.address() as import("node:net").AddressInfo).port;
await new Promise<void>((ok) => probe.close(() => ok()));

const info = { root, bare, repo, shopDir, omegaHome, runsDir, stateFile, tirionLog, tirionBin, mockUrl: baseUrl, ingestPort };
writeFileSync(join(root, "world.json"), JSON.stringify(info, null, 2));
console.log(`world: ready in ${root} (mock API ${baseUrl}, ingest port ${ingestPort})`);

const shutdown = () => server.close(() => process.exit(0));
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
