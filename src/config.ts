/** Loads and validates Sedena's settings from environment variables. Fails fast with every problem listed. */
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

export interface Config {
  readonly githubToken: string;
  /** owner/name */
  readonly githubRepo: string;
  /** The shop's folder (absolute). It may be a subfolder of its git repository. */
  readonly watchedRepoDir: string;
  readonly sonarToken: string;
  readonly sonarOrg: string;
  readonly sonarProjectKey: string;
  readonly sonarHost: string;
  /** vendor:model, e.g. google:gemini-2.5-flash. Absent: no direct model API. */
  readonly omegaModel?: string;
  /** "omega" when OMEGA_MODEL and its vendor's key are set, else "tirion" (plan mode). */
  readonly investigator: "omega" | "tirion";
  /** Absent: Tirion's configured default. */
  readonly tirionModel?: string;
  /** Tirion saved provider profile for Build (e.g. "google"). Defaults to "google" for Gemini models. */
  readonly tirionProvider?: string;
  readonly telegramBotToken?: string;
  readonly telegramChatId?: string;
  readonly nightBudgetUsd: number;
  readonly ingestPort: number;
  readonly sonarGateTimeoutMs: number;
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The env var names holding the API key for a vendor:model id, primary first.
 * Matches @future-agi/omega-core's MODEL_VENDOR_ROUTES: google/gemini accept GEMINI_API_KEY then GOOGLE_API_KEY.
 */
export function modelKeyVars(model: string): string[] {
  const vendor = model.slice(0, Math.max(0, model.indexOf(":"))).toLowerCase();
  if (vendor === "google" || vendor === "gemini") return ["GEMINI_API_KEY", "GOOGLE_API_KEY"];
  if (vendor === "claude" || vendor === "anthropic") return ["ANTHROPIC_API_KEY"];
  return [`${vendor.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`];
}

export function modelKeyVar(model: string): string {
  return modelKeyVars(model)[0]!;
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return end === value.length ? value : value.slice(0, end);
}

export function loadConfig(env: Env = process.env): Config {
  const problems: string[] = [];
  const value = (name: string) => env[name]?.trim() || undefined;
  const required = (name: string, hint: string) => {
    const v = value(name);
    if (!v) problems.push(`${name} is missing (${hint})`);
    return v ?? "";
  };
  const number = (name: string, fallback: number, ok: (n: number) => boolean, hint: string) => {
    const raw = value(name);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!ok(n)) problems.push(`${name} must be ${hint}, got "${raw}"`);
    return n;
  };

  const githubRepo = required("GITHUB_REPO", "owner/name of the shop's repository");
  if (githubRepo && !/^[\w.-]+\/[\w.-]+$/.test(githubRepo)) problems.push(`GITHUB_REPO must look like owner/name, got "${githubRepo}"`);

  const watchedRaw = required("WATCHED_REPO_DIR", "local clone of the shop");
  const watchedRepoDir = watchedRaw ? resolve(watchedRaw) : "";
  if (watchedRaw && !(existsSync(watchedRepoDir) && statSync(watchedRepoDir).isDirectory())) {
    problems.push(`WATCHED_REPO_DIR is not a folder: ${watchedRepoDir}`);
  }

  const omegaModel = value("OMEGA_MODEL");
  if (omegaModel && !omegaModel.includes(":")) problems.push(`OMEGA_MODEL must be vendor:model, got "${omegaModel}"`);
  const investigator = omegaModel?.includes(":") && modelKeyVars(omegaModel).some((k) => Boolean(value(k))) ? "omega" : "tirion";

  const tirionModel = value("TIRION_MODEL");
  const tirionProvider = value("TIRION_PROVIDER") ?? (tirionModel && /^(?:google:|gemini[:\-])/i.test(tirionModel) ? "google" : undefined);

  const sonarHost = value("SONAR_HOST") ?? "https://sonarcloud.io";
  if (!/^https?:\/\//.test(sonarHost)) problems.push(`SONAR_HOST must be an http(s) URL, got "${sonarHost}"`);

  const config: Config = {
    githubToken: required("GITHUB_TOKEN", "a token that can push and open pull requests"),
    githubRepo,
    watchedRepoDir,
    sonarToken: required("SONAR_TOKEN", "a SonarQube Cloud token"),
    sonarOrg: required("SONAR_ORG", "SonarQube Cloud organization key"),
    sonarProjectKey: required("SONAR_PROJECT_KEY", "SonarQube project key of the shop"),
    sonarHost: stripTrailingSlashes(sonarHost),
    ...(omegaModel ? { omegaModel } : {}),
    investigator,
    ...(tirionModel ? { tirionModel } : {}),
    ...(tirionProvider ? { tirionProvider } : {}),
    ...(value("TELEGRAM_BOT_TOKEN") ? { telegramBotToken: value("TELEGRAM_BOT_TOKEN") } : {}),
    ...(value("TELEGRAM_CHAT_ID") ? { telegramChatId: value("TELEGRAM_CHAT_ID") } : {}),
    nightBudgetUsd: number("NIGHT_BUDGET_USD", 3, (n) => Number.isFinite(n) && n > 0, "a positive number of dollars"),
    ingestPort: number("INGEST_PORT", 8787, (n) => Number.isInteger(n) && n > 0 && n < 65536, "a port number"),
    sonarGateTimeoutMs: number("SONAR_GATE_TIMEOUT_SECONDS", 240, (n) => Number.isFinite(n) && n > 0, "a positive number of seconds") * 1000
  };

  if (problems.length > 0) {
    throw new Error(`Sedena config is invalid (see .env.example):\n  - ${problems.join("\n  - ")}`);
  }
  return config;
}
