import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, modelKeyVar, modelKeyVars } from "../src/config.ts";

const dir = mkdtempSync(join(tmpdir(), "sedena-config-"));
const full = {
  GITHUB_TOKEN: "t",
  GITHUB_REPO: "owner/shop",
  WATCHED_REPO_DIR: dir,
  SONAR_TOKEN: "s",
  SONAR_ORG: "org",
  SONAR_PROJECT_KEY: "org_shop",
  OMEGA_MODEL: "google:gemini-2.5-flash",
  GEMINI_API_KEY: "k"
};

describe("loadConfig", () => {
  it("loads a complete environment and applies the defaults", () => {
    const config = loadConfig(full);
    expect(config).toMatchObject({ githubRepo: "owner/shop", sonarHost: "https://sonarcloud.io", nightBudgetUsd: 3, ingestPort: 8787, sonarGateTimeoutMs: 240_000 });
    expect(config.tirionModel).toBeUndefined();
    expect(config.investigator).toBe("omega");
  });

  it("investigates with Tirion in plan mode when no model key is configured", () => {
    const { OMEGA_MODEL: _m, GEMINI_API_KEY: _k, ...noModel } = full;
    expect(loadConfig(noModel)).toMatchObject({ investigator: "tirion" });
    expect(loadConfig(noModel).omegaModel).toBeUndefined();
    const { GEMINI_API_KEY: _k2, ...noKey } = full;
    expect(loadConfig(noKey)).toMatchObject({ investigator: "tirion", omegaModel: "google:gemini-2.5-flash" });
    expect(loadConfig({ ...noKey, GOOGLE_API_KEY: "k" }).investigator).toBe("omega");
    expect(loadConfig({ ...noKey, OMEGA_MODEL: "gemini:gemini-2.5-flash", GEMINI_API_KEY: "k" }).investigator).toBe("omega");
    expect(loadConfig({ ...noKey, OMEGA_MODEL: "anthropic:claude-haiku-4-5", ANTHROPIC_API_KEY: "k" }).investigator).toBe("omega");
  });

  it("maps vendor:model prefixes to the env var names omega-core expects", () => {
    expect(modelKeyVar("google:gemini-2.5-flash")).toBe("GEMINI_API_KEY");
    expect(modelKeyVars("google:gemini-2.5-flash")).toEqual(["GEMINI_API_KEY", "GOOGLE_API_KEY"]);
    expect(modelKeyVars("gemini:gemini-2.5-flash")).toEqual(["GEMINI_API_KEY", "GOOGLE_API_KEY"]);
    expect(modelKeyVars("claude:claude-haiku-4-5")).toEqual(["ANTHROPIC_API_KEY"]);
  });

  it("reads the optional values when set and defaults tirionProvider to google for Gemini models", () => {
    const config = loadConfig({ ...full, TIRION_MODEL: "gemini-2.5-flash", SONAR_HOST: "https://sq.local/", NIGHT_BUDGET_USD: "5", INGEST_PORT: "9000", SONAR_GATE_TIMEOUT_SECONDS: "120" });
    expect(config).toMatchObject({ tirionModel: "gemini-2.5-flash", tirionProvider: "google", sonarHost: "https://sq.local", nightBudgetUsd: 5, ingestPort: 9000, sonarGateTimeoutMs: 120_000 });
    expect(loadConfig({ ...full, TIRION_MODEL: "gemini-2.5-flash", TIRION_PROVIDER: "custom" }).tirionProvider).toBe("custom");
  });

  it("strips long runs of trailing slashes from SONAR_HOST cleanly", () => {
    const host = `https://sq.local${"/".repeat(20_000)}`;
    expect(loadConfig({ ...full, SONAR_HOST: host }).sonarHost).toBe("https://sq.local");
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
