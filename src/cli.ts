/**
 * Sedena's command line.
 *
 *     node src/cli.ts start      ingest server + Watcher + item workflow runner (incidents, then their sweep items)
 *     node src/cli.ts status     uptime, heartbeats, items by state, spend vs budget
 *     node src/cli.ts report     write runs/report-YYYY-MM-DD.md and send it once to Telegram
 *     node src/cli.ts check      validate config from .env / environment without printing secrets
 *     node src/cli.ts verify-log verify SHA-256 log chain and print shift metrics scorecard
 *
 * Settings come from environment variables, or from .env in the current folder (see .env.example).
 */
import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createProviderFromModel } from "@future-agi/omega-core";
import { loadConfig, modelKeyVars } from "./config.ts";
import { hasBudgetLeft } from "./cost/meter.ts";
import { createIngestServer } from "./ingest/server.ts";
import { Ledger, RunLog } from "./ledger/ledger.ts";
import { collectScorecard, formatVerifyLog } from "./ledger/verify.ts";
import { generateReport } from "./report/reporter.ts";
import { localDateString, startMorningSchedule } from "./report/scheduler.ts";
import type { TelegramConfig } from "./report/telegram.ts";
import { Runner } from "./runner.ts";
import { resolveRootDir, safeBasename } from "./safety/paths.ts";
import { scrub } from "./safety/scrub.ts";
import { formatStatus } from "./status.ts";
import { queueSiblings } from "./sweep/sweeper.ts";
import { execOk, execProcess } from "./tools/exec.ts";
import { GitHubClient } from "./tools/github.ts";
import { SonarClient } from "./tools/sonar.ts";
import { runTests } from "./tools/tests.ts";
import { runTirion } from "./tools/tirion.ts";
import { Watcher } from "./watcher/watcher.ts";
import { DONE_STATES, runItem, type ItemDeps } from "./workflow/item.ts";
import { omegaInvestigator, tirionInvestigator } from "./workflow/investigator.ts";

const usage = "usage: node src/cli.ts <start|status|report|check|verify-log> [--runs-dir runs] [--date YYYY-MM-DD] [--help]";

function parseCliArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: { "runs-dir": { type: "string", default: "runs" }, date: { type: "string" }, help: { type: "boolean", short: "h" } }
    });
  } catch (err) {
    if (err instanceof TypeError && "code" in err && err.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
      const line = err.message.split(". ")[0] ?? err.message;
      console.error(line);
      console.error(usage);
      process.exitCode = 2;
      return undefined;
    }
    throw err;
  }
}

function syncGeminiKeys(): void {
  if (process.env["GEMINI_API_KEY"] && !process.env["GOOGLE_API_KEY"]) process.env["GOOGLE_API_KEY"] = process.env["GEMINI_API_KEY"];
  if (process.env["GOOGLE_API_KEY"] && !process.env["GEMINI_API_KEY"]) process.env["GEMINI_API_KEY"] = process.env["GOOGLE_API_KEY"];
}

function optionalReportOptions() {
  syncGeminiKeys();
  const omegaModel = process.env["OMEGA_MODEL"]?.trim();
  const hasKey = omegaModel?.includes(":") && modelKeyVars(omegaModel).some((k) => Boolean(process.env[k]?.trim()));
  const model = hasKey && omegaModel ? createProviderFromModel(omegaModel) : undefined;
  const botToken = process.env["TELEGRAM_BOT_TOKEN"]?.trim();
  const chatId = process.env["TELEGRAM_CHAT_ID"]?.trim();
  const telegram: TelegramConfig | undefined = botToken && chatId ? { botToken, chatId } : undefined;
  const rawBudget = Number(process.env["NIGHT_BUDGET_USD"]);
  const budgetUsd = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : 3;
  const rawPort = Number(process.env["INGEST_PORT"]);
  const ingestPort = Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 8787;
  return { ...(model ? { model } : {}), ...(telegram ? { telegram } : {}), budgetUsd, ingestPort };
}

async function report(runsDir: string, dateOpt?: string): Promise<void> {
  const date = dateOpt ? safeBasename(dateOpt) : localDateString(new Date());
  const opts = optionalReportOptions();
  const res = await generateReport(runsDir, { date, ...opts });
  console.log(res.markdown.trimEnd());
  console.log(`sedena report: wrote ${res.file} (telegram: ${res.telegram.status})`);
}

async function status(runsDir: string): Promise<void> {
  const rawBudget = Number(process.env["NIGHT_BUDGET_USD"]);
  const budgetUsd = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : 3;
  console.log(await formatStatus(runsDir, budgetUsd));
}

async function verifyLog(runsDir: string): Promise<void> {
  const rawBudget = Number(process.env["NIGHT_BUDGET_USD"]);
  const budgetUsd = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : 3;
  const scorecard = await collectScorecard(runsDir, budgetUsd);
  console.log(formatVerifyLog(scorecard));
  if (!scorecard.verification.ok) process.exitCode = 1;
}

function check(): void {
  syncGeminiKeys();
  const config = loadConfig();
  console.log(`sedena check: ok`);
  console.log(`  watched:      ${config.watchedRepoDir}`);
  console.log(`  githubRepo:   ${config.githubRepo}`);
  console.log(`  investigator: ${config.investigator === "omega" ? `omega (${config.omegaModel})` : "tirion (plan mode)"}`);
  console.log(`  fixer model:  ${config.tirionModel ?? "(tirion default)"}${config.tirionProvider ? ` on ${config.tirionProvider}` : ""}`);
  console.log(`  budget:       $${config.nightBudgetUsd.toFixed(2)}`);
  console.log(`  ingestPort:   ${config.ingestPort}`);
  console.log(`  telegram:     ${config.telegramBotToken && config.telegramChatId ? "configured" : "not configured"}`);
}

async function start(runsDir: string): Promise<void> {
  // Keep GEMINI_API_KEY (Omega's primary Google key) and GOOGLE_API_KEY (Tirion's env source) in sync.
  syncGeminiKeys();

  const config = loadConfig();
  const ledger = new Ledger(runsDir);
  const log = new RunLog(runsDir);
  const sonar = new SonarClient({ host: config.sonarHost, token: config.sonarToken, organization: config.sonarOrg, projectKey: config.sonarProjectKey });
  const github = new GitHubClient({ token: config.githubToken, repo: config.githubRepo });
  const deps: ItemDeps = {
    ledger,
    log,
    appDir: config.watchedRepoDir,
    investigator:
      config.investigator === "omega" && config.omegaModel ? omegaInvestigator(createProviderFromModel(config.omegaModel)) : tirionInvestigator((options) => runTirion(options)),
    sonar,
    github,
    runTirion: (options) => runTirion(options),
    ...(config.tirionModel ? { tirionModel: config.tirionModel } : {}),
    ...(config.tirionProvider ? { tirionProvider: config.tirionProvider } : {}),
    gate: { timeoutMs: config.sonarGateTimeoutMs, intervalMs: Math.min(30_000, config.sonarGateTimeoutMs) },
    runTests: (dir, file) => runTests(dir, file)
  };

  let appPath = "";
  try {
    const repoRoot = resolve(await execOk(execProcess, "git", ["rev-parse", "--show-toplevel"], { cwd: config.watchedRepoDir }));
    appPath = relative(repoRoot, config.watchedRepoDir).replaceAll("\\", "/");
  } catch {
    appPath = "";
  }

  const runner = new Runner({
    ledger,
    log,
    run: (id) => runItem(id, deps),
    sweep: (incidentId) => queueSiblings(incidentId, { ledger, log, sonar, appPath }),
    budgetLeft: () => hasBudgetLeft(runsDir, config.nightBudgetUsd)
  });
  const enqueue = (id: string) => runner.enqueue(id);

  const watcher = new Watcher(ledger, log, config.watchedRepoDir, enqueue);
  const server = createIngestServer(
    async (report) => {
      const result = await watcher.handle(report);
      console.log(result.kind === "opened" ? `sedena: new incident ${result.id}` : `sedena: repeat of ${result.id} (x${result.count})`);
    },
    (err) => console.error(`sedena: watcher error: ${scrub(String(err))}`),
    {
      runsDir,
      budgetUsd: config.nightBudgetUsd,
      enqueue,
      github,
      sonar,
      ...(deps.gate ? { gate: deps.gate } : {}),
      log
    }
  );

  await log.append({ event: "sedena.started", pid: process.pid, watched: config.watchedRepoDir, ingestPort: config.ingestPort });
  const stopHeartbeat = log.startHeartbeat();
  const telegram: TelegramConfig | undefined =
    config.telegramBotToken && config.telegramChatId ? { botToken: config.telegramBotToken, chatId: config.telegramChatId } : undefined;
  const reportModel = config.investigator === "omega" && config.omegaModel ? createProviderFromModel(config.omegaModel) : undefined;
  const stopSchedule = startMorningSchedule({
    runsDir,
    onDue: async (date) => {
      const res = await generateReport(runsDir, {
        date,
        budgetUsd: config.nightBudgetUsd,
        ingestPort: config.ingestPort,
        ...(reportModel ? { model: reportModel } : {}),
        ...(telegram ? { telegram } : {})
      });
      console.log(`sedena: morning report written to ${res.file} (telegram: ${res.telegram.status})`);
    },
    onError: (err) => console.error(`sedena: morning report error: ${scrub(String(err))}`)
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(config.ingestPort, ok);
  });
  console.log(`sedena: watching ${config.watchedRepoDir}`);
  console.log(`sedena: investigator: ${config.investigator === "omega" ? `Omega agent on ${config.omegaModel}` : "Tirion headless, plan mode (no model key configured)"}`);
  console.log(`sedena: POST http://localhost:${config.ingestPort}/ingest (set SEDENA_INGEST_URL=http://localhost:${config.ingestPort} in the shop)`);
  console.log(`sedena: morning report http://localhost:${config.ingestPort}/ (courtroom at /court)`);
  console.log(`sedena: ledger and run log in ${runsDir}`);

  // Items left unfinished (or waiting) by an earlier process continue from their last Omega checkpoint.
  // Done incidents whose siblings were not queued before a crash are swept first.
  for (const item of await ledger.list()) {
    if (item.kind === "incident" && item.state === "pr_opened" && !item.evidence["swept"]) {
      await runner.sweepIncident(item.id);
    } else if (!DONE_STATES.has(item.state)) {
      enqueue(item.id);
    }
  }

  const stop = () => {
    console.log("sedena: stopping");
    stopHeartbeat();
    stopSchedule();
    server.close();
    void log.append({ event: "sedena.stopped", pid: process.pid }).finally(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

async function main(): Promise<void> {
  const parsed = parseCliArgs();
  if (!parsed) return;
  const { values, positionals } = parsed;
  const command = positionals[0];
  const runsDir = resolveRootDir(values["runs-dir"]);

  if (existsSync(".env")) process.loadEnvFile(".env");

  if (values.help) console.log(usage);
  else if (command === "start") await start(runsDir);
  else if (command === "status") await status(runsDir);
  else if (command === "report") await report(runsDir, values.date);
  else if (command === "check") check();
  else if (command === "verify-log") await verifyLog(runsDir);
  else {
    console.error(usage);
    process.exitCode = 2;
  }
}

await main();
