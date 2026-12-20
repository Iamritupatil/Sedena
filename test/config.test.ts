import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const dir = mkdtempSync(join(tmpdir(), "sedena-config-"));
const full = {
  GITHUB_TOKEN: "t",
  GITHUB_REPO: "owner/shop",
  WATCHED_REPO_DIR: dir,
  SONAR_TOKEN: "s",
  SONAR_ORG: "org",
  SONAR_PROJECT_KEY: "org_shop",
  OMEGA_MODEL: "anthropic:claude-haiku-4-5",
  ANTHROPIC_API_KEY: "k"
};

describe("loadConfig", () => {
  it("loads a complete environment and applies the defaults", () => {
    const config = loadConfig(full);
    expect(config).toMatchObject({ githubRepo: "owner/shop", sonarHost: "https://sonarcloud.io", nightBudgetUsd: 3, ingestPort: 8787 });
    expect(config.tirionModel).toBeUndefined();
    expect(config.investigator).toBe("omega");
  });

  it("investigates with Tirion in plan mode when no model key is configured", () => {
    const { OMEGA_MODEL: _m, ANTHROPIC_API_KEY: _k, ...noModel } = full;
    expect(loadConfig(noModel)).toMatchObject({ investigator: "tirion" });
    expect(loadConfig(noModel).omegaModel).toBeUndefined();
    const { ANTHROPIC_API_KEY: _k2, ...noKey } = full;
    expect(loadConfig(noKey)).toMatchObject({ investigator: "tirion", omegaModel: "anthropic:claude-haiku-4-5" });
    expect(loadConfig({ ...noKey, OMEGA_MODEL: "claude:claude-haiku-4-5", ANTHROPIC_API_KEY: "k" }).investigator).toBe("omega");
    expect(loadConfig({ ...noKey, OMEGA_MODEL: "tokenrouter:anthropic/x", TOKENROUTER_API_KEY: "k" }).investigator).toBe("omega");
  });

  it("reads the optional values when set", () => {
    const config = loadConfig({ ...full, TIRION_MODEL: "m", SONAR_HOST: "https://sq.local/", NIGHT_BUDGET_USD: "5", INGEST_PORT: "9000" });
    expect(config).toMatchObject({ tirionModel: "m", sonarHost: "https://sq.local", nightBudgetUsd: 5, ingestPort: 9000 });
  });

  it("fails fast listing every problem", () => {
    const bad = { ...full, GITHUB_TOKEN: "", GITHUB_REPO: "noslash", WATCHED_REPO_DIR: join(dir, "missing"), OMEGA_MODEL: "bare", INGEST_PORT: "x" };
    let message = "";
    try {
      loadConfig(bad);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("GITHUB_TOKEN is missing");
    expect(message).toContain("GITHUB_REPO must look like owner/name");
    expect(message).toContain("WATCHED_REPO_DIR is not a folder");
    expect(message).toContain("OMEGA_MODEL must be vendor:model");
    expect(message).toContain("INGEST_PORT must be a port number");
  });
});
