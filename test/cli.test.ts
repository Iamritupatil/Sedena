import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";

const origCwd = process.cwd();
const origArgv = [...process.argv];
const origEnv = { ...process.env };

function resetProcessState(): void {
  process.chdir(origCwd);
  process.argv = [...origArgv];
  process.exitCode = undefined;
  for (const key of Object.keys(process.env)) {
    if (!(key in origEnv)) delete process.env[key];
  }
  for (const [key, val] of Object.entries(origEnv)) {
    process.env[key] = val;
  }
}

async function importCli(args: string[], cwd?: string) {
  vi.resetModules();
  if (cwd) process.chdir(cwd);
  process.argv = ["node", "src/cli.ts", ...args];
  process.exitCode = undefined;
  return import("../src/cli.ts");
}

describe("cli", () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "sedena-cli-"));
    delete process.env["GEMINI_API_KEY"];
    delete process.env["GOOGLE_API_KEY"];
    delete process.env["OMEGA_MODEL"];
    delete process.env["TIRION_MODEL"];
    delete process.env["TIRION_PROVIDER"];
    delete process.env["TELEGRAM_BOT_TOKEN"];
    delete process.env["TELEGRAM_CHAT_ID"];
    delete process.env["NIGHT_BUDGET_USD"];
    delete process.env["INGEST_PORT"];
  });

  afterEach(() => {
    vi.doUnmock("@future-agi/omega-core");
    vi.doUnmock("../src/ingest/server.ts");
    vi.doUnmock("../src/report/reporter.ts");
    vi.doUnmock("../src/report/scheduler.ts");
    vi.doUnmock("../src/runner.ts");
    vi.doUnmock("../src/watcher/watcher.ts");
    vi.doUnmock("../src/workflow/item.ts");
    vi.doUnmock("../src/workflow/investigator.ts");
    vi.doUnmock("../src/sweep/sweeper.ts");
    vi.doUnmock("../src/tools/exec.ts");
    vi.doUnmock("../src/tools/tirion.ts");
    vi.doUnmock("../src/tools/tests.ts");
    vi.doUnmock("../src/cost/meter.ts");
    vi.doUnmock("../src/ledger/ledger.ts");
    vi.restoreAllMocks();
    resetProcessState();
  });

  it("prints usage and sets exitCode 2 when subcommand is missing or unknown", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await importCli([], workDir);
    expect(process.exitCode).toBe(2);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("usage: node src/cli.ts"));

    errSpy.mockClear();
    await importCli(["bogus-cmd"], workDir);
    expect(process.exitCode).toBe(2);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("usage: node src/cli.ts"));
  });

  it("prints usage and exits with code 0 for -h", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await expect(importCli(["-h"], workDir)).resolves.toBeDefined();
    expect(process.exitCode).toBeUndefined();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("usage: node src/cli.ts"));
  });

  it("prints one short line naming the option and usage on stderr and exits with code 2 for unknown options", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    for (const args of [["--bogus"], ["-x"], ["status", "--unknown-flag"]]) {
      const opt = args[args.length - 1]!;
      errSpy.mockClear();
      await expect(importCli(args, workDir)).resolves.toBeDefined();
      expect(process.exitCode).toBe(2);
      expect(errSpy).toHaveBeenCalledTimes(2);
      expect(errSpy.mock.calls[0]?.[0]).toContain(opt);
      expect(errSpy.mock.calls[0]?.[0]).not.toContain("\n");
      expect(errSpy.mock.calls[1]?.[0]).toContain("usage: node src/cli.ts");
    }
  });

  it("throws on missing flag values, unsafe --runs-dir, and unsafe --date", async () => {
    await expect(importCli(["status", "--runs-dir"], workDir)).rejects.toThrow();
    await expect(importCli(["status", "--runs-dir", "../escape"], workDir)).rejects.toThrow();

    vi.doMock("../src/report/reporter.ts", () => ({
      generateReport: vi.fn(async () => ({ file: "r.md", markdown: "md", telegram: { status: "skipped" } }))
    }));
    await expect(importCli(["report", "--date", "../bad"], workDir)).rejects.toThrow(/unsafe filename/);
  });

  it("runs `check` with both omega+telegram and tirion-default configurations and loads .env", async () => {
    const watched = join(workDir, "watched");
    mkdirSync(watched, { recursive: true });
    writeFileSync(
      join(workDir, ".env"),
      [
        "GITHUB_TOKEN=ghp_secret",
        "GITHUB_REPO=o/shop",
        `WATCHED_REPO_DIR=${watched}`,
        "SONAR_TOKEN=squ_secret",
        "SONAR_ORG=org",
        "SONAR_PROJECT_KEY=org_shop",
        "OMEGA_MODEL=google:gemini-2.5-flash",
        "GEMINI_API_KEY=gkey",
        "TIRION_MODEL=gemini-2.5-flash",
        "TELEGRAM_BOT_TOKEN=bot",
        "TELEGRAM_CHAT_ID=chat"
      ].join("\n")
    );

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args.join(" ")));

    await importCli(["check"], workDir);
    expect(process.exitCode).toBeUndefined();
    expect(process.env["GOOGLE_API_KEY"]).toBe("gkey");
    const out1 = logs.join("\n");
    expect(out1).toContain("sedena check: ok");
    expect(out1).toContain("investigator: omega (google:gemini-2.5-flash)");
    expect(out1).toContain("fixer model:  gemini-2.5-flash on google");
    expect(out1).toContain("telegram:     configured");

    // Second check: GOOGLE_API_KEY syncs to GEMINI_API_KEY, tirion fallback without model/telegram
    logs.length = 0;
    const workDir2 = mkdtempSync(join(tmpdir(), "sedena-cli-2-"));
    const watched2 = join(workDir2, "watched");
    mkdirSync(watched2, { recursive: true });
    delete process.env["GEMINI_API_KEY"];
    delete process.env["OMEGA_MODEL"];
    delete process.env["TIRION_MODEL"];
    delete process.env["TIRION_PROVIDER"];
    delete process.env["TELEGRAM_BOT_TOKEN"];
    delete process.env["TELEGRAM_CHAT_ID"];
    process.env["GOOGLE_API_KEY"] = "goog-only";
    process.env["GITHUB_TOKEN"] = "t";
    process.env["GITHUB_REPO"] = "o/shop";
    process.env["WATCHED_REPO_DIR"] = watched2;
    process.env["SONAR_TOKEN"] = "s";
    process.env["SONAR_ORG"] = "org";
    process.env["SONAR_PROJECT_KEY"] = "org_shop";

    await importCli(["check"], workDir2);
    expect(process.env["GEMINI_API_KEY"]).toBe("goog-only");
    const out2 = logs.join("\n");
    expect(out2).toContain("investigator: tirion (plan mode)");
    expect(out2).toContain("fixer model:  (tirion default)");
    expect(out2).toContain("telegram:     not configured");
  });

  it("runs `status` with custom and fallback NIGHT_BUDGET_USD", async () => {
    const runsDir = join(workDir, "custom-runs");
    const ledger = new Ledger(runsDir);
    await ledger.create({ id: "inc-1", kind: "incident", state: "open" });

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args.join(" ")));

    process.env["NIGHT_BUDGET_USD"] = "12.5";
    await importCli(["status", "--runs-dir", "custom-runs"], workDir);
    expect(logs.join("\n")).toContain("$12.50 budget");

    logs.length = 0;
    process.env["NIGHT_BUDGET_USD"] = "not-a-number";
    await importCli(["status", "--runs-dir", runsDir], workDir);
    expect(logs.join("\n")).toContain("$3.00 budget");
  });

  it("runs `verify-log` and sets exitCode 1 when log verification fails", async () => {
    const runsDir = join(workDir, "runs");
    const log = new RunLog(runsDir, () => new Date("2026-12-21T01:00:00Z"));
    await log.append({ event: "sedena.started", pid: 1 });

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args.join(" ")));

    process.env["NIGHT_BUDGET_USD"] = "7";
    await importCli(["verify-log", "--runs-dir", runsDir], workDir);
    expect(process.exitCode).toBeUndefined();
    expect(logs.join("\n")).toContain("sedena verify-log: OK");
    expect(logs.join("\n")).toContain("$7.00 budget");

    // Empty/missing runsDir fails verification -> exitCode 1
    logs.length = 0;
    process.env["NIGHT_BUDGET_USD"] = "-2";
    await importCli(["verify-log", "--runs-dir", join(workDir, "missing-runs")], workDir);
    expect(process.exitCode).toBe(1);
    expect(logs.join("\n")).toContain("sedena verify-log: FAILED");
    expect(logs.join("\n")).toContain("$3.00 budget");
  });

  it("runs `report` with explicit --date and optional model/telegram/budget/port options, and without --date", async () => {
    const generateReport = vi.fn(async (_runsDir: string, _opts: Record<string, unknown>) => ({
      file: "runs/report-2026-12-21.md",
      markdown: "# Report\n",
      telegram: { status: "sent" }
    }));
    const fakeModel = { id: "fake-model" };
    const createProviderFromModel = vi.fn(() => fakeModel);

    vi.doMock("../src/report/reporter.ts", () => ({ generateReport }));
    vi.doMock("@future-agi/omega-core", () => ({ createProviderFromModel }));

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args.join(" ")));

    process.env["OMEGA_MODEL"] = "google:gemini-2.5-flash";
    process.env["GEMINI_API_KEY"] = "key";
    process.env["TELEGRAM_BOT_TOKEN"] = "tok";
    process.env["TELEGRAM_CHAT_ID"] = "chat";
    process.env["NIGHT_BUDGET_USD"] = "10";
    process.env["INGEST_PORT"] = "9090";

    await importCli(["report", "--runs-dir", "runs", "--date", "2026-12-21"], workDir);
    expect(createProviderFromModel).toHaveBeenCalledWith("google:gemini-2.5-flash");
    expect(generateReport).toHaveBeenCalledWith(join(workDir, "runs"), {
      date: "2026-12-21",
      model: fakeModel,
      telegram: { botToken: "tok", chatId: "chat" },
      budgetUsd: 10,
      ingestPort: 9090
    });
    expect(logs.join("\n")).toContain("sedena report: wrote runs/report-2026-12-21.md (telegram: sent)");

    // Without --date, invalid port/budget, no model/telegram
    generateReport.mockClear();
    createProviderFromModel.mockClear();
    delete process.env["OMEGA_MODEL"];
    delete process.env["GEMINI_API_KEY"];
    delete process.env["GOOGLE_API_KEY"];
    delete process.env["TELEGRAM_BOT_TOKEN"];
    delete process.env["TELEGRAM_CHAT_ID"];
    process.env["NIGHT_BUDGET_USD"] = "0";
    process.env["INGEST_PORT"] = "70000";

    await importCli(["report", "--runs-dir", "runs"], workDir);
    expect(createProviderFromModel).not.toHaveBeenCalled();
    expect(generateReport).toHaveBeenCalledWith(
      join(workDir, "runs"),
      expect.objectContaining({
        date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        budgetUsd: 3,
        ingestPort: 8787
      })
    );
    const secondCallOpts = generateReport.mock.calls[0]?.[1];
    expect(secondCallOpts?.["model"]).toBeUndefined();
    expect(secondCallOpts?.["telegram"]).toBeUndefined();
  });

  it("runs `start` with omega investigator, git appPath, ledger recovery, server/scheduler callbacks, and SIGINT shutdown", async () => {
    const watched = join(workDir, "repo", "shop");
    mkdirSync(watched, { recursive: true });
    process.env["GITHUB_TOKEN"] = "ghp_tok";
    process.env["GITHUB_REPO"] = "o/shop";
    process.env["WATCHED_REPO_DIR"] = watched;
    process.env["SONAR_TOKEN"] = "squ_tok";
    process.env["SONAR_ORG"] = "org";
    process.env["SONAR_PROJECT_KEY"] = "org_shop";
    process.env["OMEGA_MODEL"] = "google:gemini-2.5-flash";
    process.env["GEMINI_API_KEY"] = "gkey";
    process.env["TIRION_MODEL"] = "gemini-2.5-flash";
    process.env["TIRION_PROVIDER"] = "google";
    process.env["TELEGRAM_BOT_TOKEN"] = "bot";
    process.env["TELEGRAM_CHAT_ID"] = "chat";
    process.env["INGEST_PORT"] = "9911";

    let capturedHandle: ((r: unknown) => Promise<void>) | undefined;
    let capturedServerError: ((e: unknown) => void) | undefined;
    let capturedOnDue: ((d: string) => Promise<void>) | undefined;
    let capturedScheduleError: ((e: unknown) => void) | undefined;
    let capturedRunnerOpts: { run: (id: string) => Promise<void>; sweep: (id: string) => Promise<void>; budgetLeft: () => Promise<boolean> } | undefined;

    const fakeServer = {
      once: vi.fn(),
      listen: vi.fn((_port: number, cb: () => void) => cb()),
      close: vi.fn()
    };
    const stopHeartbeat = vi.fn();
    const stopSchedule = vi.fn();
    const appendLog = vi.fn(async () => undefined);
    const sweepIncident = vi.fn(async () => undefined);
    const enqueue = vi.fn();
    const watcherHandle = vi
      .fn()
      .mockResolvedValueOnce({ kind: "opened", id: "inc-new" })
      .mockResolvedValueOnce({ kind: "repeat", id: "inc-new", count: 3 });
    const generateReport = vi.fn(async () => ({ file: "r.md", markdown: "", telegram: { status: "sent" } }));
    const runItem = vi.fn(async () => undefined);
    const queueSiblings = vi.fn(async () => []);
    const hasBudgetLeft = vi.fn(async () => true);

    vi.doMock("@future-agi/omega-core", () => ({
      createProviderFromModel: vi.fn(() => ({ provider: "omega" }))
    }));
    vi.doMock("../src/tools/exec.ts", () => ({
      execProcess: vi.fn(),
      execOk: vi.fn(async () => join(workDir, "repo"))
    }));
    vi.doMock("../src/tools/tirion.ts", () => ({ runTirion: vi.fn(async () => ({ exitCode: 0 })) }));
    vi.doMock("../src/tools/tests.ts", () => ({ runTests: vi.fn(async () => ({ passed: true })) }));
    vi.doMock("../src/workflow/investigator.ts", () => ({
      omegaInvestigator: vi.fn(() => vi.fn()),
      tirionInvestigator: vi.fn(() => vi.fn())
    }));
    vi.doMock("../src/workflow/item.ts", () => ({
      DONE_STATES: new Set(["pr_opened", "pr_merged", "left_for_you", "left_for_human", "failed"]),
      runItem
    }));
    vi.doMock("../src/sweep/sweeper.ts", () => ({ queueSiblings }));
    vi.doMock("../src/cost/meter.ts", () => ({ hasBudgetLeft }));
    vi.doMock("../src/report/reporter.ts", () => ({ generateReport }));
    vi.doMock("../src/report/scheduler.ts", () => ({
      localDateString: () => "2026-12-21",
      startMorningSchedule: vi.fn((opts: { onDue: (d: string) => Promise<void>; onError: (e: unknown) => void }) => {
        capturedOnDue = opts.onDue;
        capturedScheduleError = opts.onError;
        return stopSchedule;
      })
    }));
    vi.doMock("../src/ledger/ledger.ts", () => ({
      Ledger: class {
        async list() {
          return [
            { id: "inc-unswept", kind: "incident", state: "pr_opened", evidence: {} },
            { id: "inc-open", kind: "incident", state: "open", evidence: {} },
            { id: "inc-done", kind: "incident", state: "pr_opened", evidence: { swept: true } }
          ];
        }
      },
      RunLog: class {
        append = appendLog;
        startHeartbeat = () => stopHeartbeat;
      }
    }));
    vi.doMock("../src/runner.ts", () => ({
      Runner: class {
        constructor(opts: typeof capturedRunnerOpts) {
          capturedRunnerOpts = opts;
        }
        enqueue = enqueue;
        sweepIncident = sweepIncident;
      }
    }));
    vi.doMock("../src/watcher/watcher.ts", () => ({
      Watcher: class {
        handle = watcherHandle;
      }
    }));
    vi.doMock("../src/ingest/server.ts", () => ({
      createIngestServer: vi.fn((handle, onError) => {
        capturedHandle = handle;
        capturedServerError = onError;
        return fakeServer;
      })
    }));

    const logs: string[] = [];
    const errLogs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args.join(" ")));
    vi.spyOn(console, "error").mockImplementation((...args) => errLogs.push(args.join(" ")));
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    await importCli(["start", "--runs-dir", "runs"], workDir);

    expect(fakeServer.listen).toHaveBeenCalledWith(9911, expect.any(Function));
    expect(sweepIncident).toHaveBeenCalledWith("inc-unswept");
    expect(enqueue).toHaveBeenCalledWith("inc-open");
    expect(enqueue).not.toHaveBeenCalledWith("inc-done");
    expect(logs.join("\n")).toContain("Omega agent on google:gemini-2.5-flash");

    // Exercise ingest, error, scheduler, and runner callbacks
    await capturedHandle?.({ service: "shop-api", level: "error", message: "boom", stack: "s" });
    await capturedHandle?.({ service: "shop-api", level: "error", message: "boom", stack: "s" });
    expect(logs.join("\n")).toContain("sedena: new incident inc-new");
    expect(logs.join("\n")).toContain("sedena: repeat of inc-new (x3)");

    capturedServerError?.(new Error("ghp_1234567890abcdef1234567890abcdef123456"));
    await capturedOnDue?.("2026-12-21");
    capturedScheduleError?.(new Error("boom"));
    expect(generateReport).toHaveBeenCalled();
    expect(errLogs.join("\n")).toContain("watcher error:");
    expect(errLogs.join("\n")).toContain("morning report error:");

    await capturedRunnerOpts?.run("inc-open");
    await capturedRunnerOpts?.sweep("inc-unswept");
    await capturedRunnerOpts?.budgetLeft();
    expect(runItem).toHaveBeenCalledWith("inc-open", expect.any(Object));
    expect(queueSiblings).toHaveBeenCalledWith("inc-unswept", expect.objectContaining({ appPath: "shop" }));
    expect(hasBudgetLeft).toHaveBeenCalled();

    // Exercise SIGINT graceful shutdown
    process.emit("SIGINT");
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
    expect(stopHeartbeat).toHaveBeenCalled();
    expect(stopSchedule).toHaveBeenCalled();
    expect(fakeServer.close).toHaveBeenCalled();
    expect(appendLog).toHaveBeenCalledWith(expect.objectContaining({ event: "sedena.stopped" }));
    process.removeAllListeners("SIGTERM");
  });

  it("runs `start` with tirion investigator fallback and git failure fallback", async () => {
    const watched = join(workDir, "shop");
    mkdirSync(watched, { recursive: true });
    process.env["GITHUB_TOKEN"] = "ghp_tok";
    process.env["GITHUB_REPO"] = "o/shop";
    process.env["WATCHED_REPO_DIR"] = watched;
    process.env["SONAR_TOKEN"] = "squ_tok";
    process.env["SONAR_ORG"] = "org";
    process.env["SONAR_PROJECT_KEY"] = "org_shop";

    let capturedRunnerOpts: { sweep: (id: string) => Promise<void> } | undefined;
    const stopHeartbeat = vi.fn();
    const stopSchedule = vi.fn();
    const fakeServer = { once: vi.fn(), listen: vi.fn((_p: number, cb: () => void) => cb()), close: vi.fn() };
    const queueSiblings = vi.fn(async () => []);

    vi.doMock("../src/tools/exec.ts", () => ({
      execProcess: vi.fn(),
      execOk: vi.fn(async () => {
        throw new Error("not a git repo");
      })
    }));
    vi.doMock("../src/sweep/sweeper.ts", () => ({ queueSiblings }));
    vi.doMock("../src/report/scheduler.ts", () => ({
      localDateString: () => "2026-12-21",
      startMorningSchedule: vi.fn(() => stopSchedule)
    }));
    vi.doMock("../src/ledger/ledger.ts", () => ({
      Ledger: class {
        async list() {
          return [];
        }
      },
      RunLog: class {
        append = vi.fn(async () => undefined);
        startHeartbeat = () => stopHeartbeat;
      }
    }));
    vi.doMock("../src/runner.ts", () => ({
      Runner: class {
        constructor(opts: typeof capturedRunnerOpts) {
          capturedRunnerOpts = opts;
        }
        enqueue = vi.fn();
        sweepIncident = vi.fn(async () => undefined);
      }
    }));
    vi.doMock("../src/ingest/server.ts", () => ({ createIngestServer: vi.fn(() => fakeServer) }));

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args.join(" ")));
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    await importCli(["start", "--runs-dir", "runs"], workDir);
    expect(logs.join("\n")).toContain("Tirion headless, plan mode (no model key configured)");

    await capturedRunnerOpts?.sweep("inc-1");
    expect(queueSiblings).toHaveBeenCalledWith("inc-1", expect.objectContaining({ appPath: "" }));

    process.emit("SIGTERM");
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
    process.removeAllListeners("SIGINT");
  });
});
