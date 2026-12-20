/**
 * Sedena's command line.
 *
 *     node src/cli.ts start    ingest server + Watcher + item workflow runner (incidents, then their sweep items)
 *     node src/cli.ts status   items and their states, from the ledger
 *
 * Settings come from environment variables, or from .env in the current folder (see .env.example).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createProviderFromModel } from "@future-agi/omega-core";
import { loadConfig } from "./config.ts";
import { createIngestServer } from "./ingest/server.ts";
import { Ledger, RunLog } from "./ledger/ledger.ts";
import { Runner } from "./runner.ts";
import { scrub } from "./safety/scrub.ts";
import { queueSiblings } from "./sweep/sweeper.ts";
import { GitHubClient } from "./tools/github.ts";
import { SonarClient } from "./tools/sonar.ts";
import { runTests } from "./tools/tests.ts";
import { runTirion } from "./tools/tirion.ts";
import { Watcher } from "./watcher/watcher.ts";
import { DONE_STATES, runItem, type ItemDeps } from "./workflow/item.ts";
import { omegaInvestigator, tirionInvestigator } from "./workflow/investigator.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "runs-dir": { type: "string", default: "runs" } }
});
const command = positionals[0];
const runsDir = resolve(values["runs-dir"]);

if (existsSync(".env")) process.loadEnvFile(".env");

async function status(): Promise<void> {
  const items = await new Ledger(runsDir).list();
  if (items.length === 0) {
    console.log(`sedena status: no items in ${runsDir}`);
    return;
  }
  console.log(`sedena status: ${items.length} item(s) in ${runsDir}`);
  for (const item of items) {
    console.log(
      [item.id.padEnd(24), item.kind.padEnd(9), item.state.padEnd(14), `x${item.count ?? 1}`.padEnd(6), `steps: ${item.stepsDone.join(",") || "-"}`.padEnd(40), item.updatedAt, item.prUrl ?? ""].join(" ").trimEnd()
    );
    if (item.error) console.log(`    ${item.error.type}: ${item.error.message}`);
  }
}

async function start(): Promise<void> {
  const config = loadConfig();
  const ledger = new Ledger(runsDir);
  const log = new RunLog(runsDir);
  const sonar = new SonarClient({ host: config.sonarHost, token: config.sonarToken, organization: config.sonarOrg, projectKey: config.sonarProjectKey });
  const deps: ItemDeps = {
    ledger,
    log,
    appDir: config.watchedRepoDir,
    investigator:
      config.investigator === "omega" && config.omegaModel ? omegaInvestigator(createProviderFromModel(config.omegaModel)) : tirionInvestigator((options) => runTirion(options)),
    sonar,
    github: new GitHubClient({ token: config.githubToken, repo: config.githubRepo }),
    runTirion: (options) => runTirion(options),
    ...(config.tirionModel ? { tirionModel: config.tirionModel } : {}),
    runTests: (dir, file) => runTests(dir, file)
  };

  const runner = new Runner({
    ledger,
    log,
    run: (id) => runItem(id, deps),
    sweep: (incidentId) => queueSiblings(incidentId, { ledger, log, sonar }),
    // Spec 06 adds the cost meter; until then the budget is never used up.
    budgetLeft: () => true
  });
  const enqueue = (id: string) => runner.enqueue(id);

  const watcher = new Watcher(ledger, log, config.watchedRepoDir, enqueue);
  const server = createIngestServer(
    async (report) => {
      const result = await watcher.handle(report);
      console.log(result.kind === "opened" ? `sedena: new incident ${result.id}` : `sedena: repeat of ${result.id} (x${result.count})`);
    },
    (err) => console.error(`sedena: watcher error: ${scrub(String(err))}`)
  );

  await log.append({ event: "sedena.started", pid: process.pid, watched: config.watchedRepoDir, ingestPort: config.ingestPort });
  const stopHeartbeat = log.startHeartbeat();
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(config.ingestPort, ok);
  });
  console.log(`sedena: watching ${config.watchedRepoDir}`);
  console.log(`sedena: investigator: ${config.investigator === "omega" ? `Omega agent on ${config.omegaModel}` : "Tirion headless, plan mode (no model key configured)"}`);
  console.log(`sedena: POST http://localhost:${config.ingestPort}/ingest (set SEDENA_INGEST_URL=http://localhost:${config.ingestPort} in the shop)`);
  console.log(`sedena: ledger and run log in ${runsDir}`);

  // Items left unfinished (or waiting) by an earlier process continue from their last Omega checkpoint.
  for (const item of await ledger.list()) {
    if (!DONE_STATES.has(item.state)) enqueue(item.id);
  }

  const stop = () => {
    console.log("sedena: stopping");
    stopHeartbeat();
    server.close();
    void log.append({ event: "sedena.stopped", pid: process.pid }).finally(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (command === "start") await start();
else if (command === "status") await status();
else {
  console.error("usage: node src/cli.ts <start|status> [--runs-dir runs]");
  process.exitCode = 2;
}
