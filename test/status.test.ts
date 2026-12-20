import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { recordCost } from "../src/cost/meter.ts";
import { Ledger, RunLog } from "../src/ledger/ledger.ts";
import { formatStatus } from "../src/status.ts";

describe("status and check", () => {
  it("shows uptime, heartbeats, items by state and spend versus budget", async () => {
    const runsDir = join(mkdtempSync(join(tmpdir(), "sedena-status-")), "runs");
    const ledger = new Ledger(runsDir);
    let t = Date.parse("2026-12-21T00:00:00Z");
    const log = new RunLog(runsDir, () => new Date(t));

    await ledger.create({ id: "inc-1", kind: "incident", state: "pr_opened", prUrl: "https://github.com/o/shop/pull/1" });
    await ledger.create({ id: "inc-1-sweep-1", kind: "sweep", state: "waiting" });
    await log.append({ event: "sedena.started", pid: 1 });
    await log.append({ event: "heartbeat", pid: 1 });
    t += 120_000;
    await log.append({ event: "heartbeat", pid: 1 });
    await recordCost(runsDir, { who: "investigator", itemId: "inc-1", costUsd: 0.25 });

    const out = await formatStatus(runsDir, 3);
    expect(out).toContain("sedena status: 2 item(s)");
    expect(out).toContain("uptime:     2m 0s");
    expect(out).toContain("heartbeats: 2 (last 2026-12-21T00:02:00.000Z)");
    expect(out).toContain("by state:   pr_opened=1, waiting=1");
    expect(out).toContain("spend:      $0.2500 / $3.00 budget (1 call(s))");
  });

  it("checks config via CLI without printing secret values", () => {
    const dir = mkdtempSync(join(tmpdir(), "sedena-check-"));
    const out = execFileSync(process.execPath, ["src/cli.ts", "check"], {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_TOKEN: "ghp_super_secret_do_not_print",
        GITHUB_REPO: "o/shop",
        WATCHED_REPO_DIR: dir,
        SONAR_TOKEN: "squ_super_secret_do_not_print",
        SONAR_ORG: "org",
        SONAR_PROJECT_KEY: "org_shop",
        OMEGA_MODEL: "google:gemini-2.5-flash",
        GEMINI_API_KEY: "AIzaSecretDoNotPrint",
        TIRION_MODEL: "gemini-2.5-flash"
      }
    });
    expect(out).toContain("sedena check: ok");
    expect(out).toContain("investigator: omega (google:gemini-2.5-flash)");
    expect(out).toContain("fixer model:  gemini-2.5-flash on google");
    expect(out).not.toContain("super_secret");
    expect(out).not.toContain("AIzaSecret");
  });
});
