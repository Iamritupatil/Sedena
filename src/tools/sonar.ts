/**
 * SonarQube Web API client: open issues for a file and line range, rule details, open issues by rule key,
 * and a pull request's quality gate status.
 */

export type Fetch = typeof fetch;

export interface SonarOptions {
  readonly host: string;
  readonly token: string;
  readonly organization: string;
  readonly projectKey: string;
  readonly fetch?: Fetch;
}

export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  /** Path relative to the project's base folder. */
  readonly file: string;
  readonly line?: number;
  readonly endLine?: number;
  readonly message: string;
  readonly creationDate: string;
}

export interface SonarRule {
  readonly key: string;
  readonly name: string;
  /** Plain text, HTML tags removed. */
  readonly description: string;
}

export type QualityGateStatus = "OK" | "WARN" | "ERROR" | "NONE";

export interface PullRequestAnalysis {
  readonly qualityGate: QualityGateStatus;
  /** The commit SonarQube analysed, when it says. */
  readonly commit?: string;
}

interface RawIssue {
  key: string;
  rule: string;
  component: string;
  line?: number;
  textRange?: { startLine: number; endLine: number };
  message: string;
  creationDate: string;
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return end === value.length ? value : value.slice(0, end);
}

function replaceHtmlTags(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf("<", i);
    if (open === -1) {
      out += html.slice(i);
      break;
    }
    const close = html.indexOf(">", open + 1);
    if (close === -1) {
      out += html.slice(i);
      break;
    }
    if (close === open + 1) {
      out += html.slice(i, close + 1);
      i = close + 1;
    } else {
      out += `${html.slice(i, open)} `;
      i = close + 1;
    }
  }
  return out;
}

function collapseNewlineWhitespace(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i]!)) {
      const start = i;
      let hasNewline = false;
      while (i < text.length && /\s/.test(text[i]!)) {
        if (text[i] === "\n") hasNewline = true;
        i++;
      }
      out += hasNewline ? "\n" : text.slice(start, i);
    } else {
      const start = i;
      while (i < text.length && !/\s/.test(text[i]!)) i++;
      out += text.slice(start, i);
    }
  }
  return out;
}

const stripHtml = (html: string) =>
  collapseNewlineWhitespace(
    replaceHtmlTags(html)
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/[ \t]+/g, " ")
  ).trim();

export class SonarClient {
  private readonly options: SonarOptions;
  private readonly fetch: Fetch;

  constructor(options: SonarOptions) {
    this.options = options;
    this.fetch = options.fetch ?? fetch;
  }

  private async get<T>(path: string, params: Record<string, string>): Promise<T> {
    const url = new URL(path, `${stripTrailingSlashes(this.options.host)}/`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await this.fetch(url, { headers: { authorization: `Bearer ${this.options.token}`, accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`SonarQube ${path} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return (await res.json()) as T;
  }

  private toIssue(raw: RawIssue): SonarIssue {
    const prefix = `${this.options.projectKey}:`;
    const start = raw.textRange?.startLine ?? raw.line;
    const end = raw.textRange?.endLine ?? raw.line;
    return {
      key: raw.key,
      rule: raw.rule,
      file: raw.component.startsWith(prefix) ? raw.component.slice(prefix.length) : raw.component,
      ...(start === undefined ? {} : { line: start }),
      ...(end === undefined ? {} : { endLine: end }),
      message: raw.message,
      creationDate: raw.creationDate
    };
  }

  private async searchIssues(params: Record<string, string>): Promise<SonarIssue[]> {
    const body = await this.get<{ issues: RawIssue[] }>("api/issues/search", {
      organization: this.options.organization,
      resolved: "false",
      ps: "500",
      ...params
    });
    return body.issues.map((i) => this.toIssue(i));
  }

  /** Open issues in `file` (relative to the project) that touch any line from `fromLine` to `toLine`. */
  async issuesForLines(file: string, fromLine: number, toLine: number): Promise<SonarIssue[]> {
    const issues = await this.searchIssues({ componentKeys: `${this.options.projectKey}:${file}` });
    return issues.filter((i) => i.file === file && i.line !== undefined && i.line <= toLine && (i.endLine ?? i.line) >= fromLine);
  }

  async rule(key: string): Promise<SonarRule> {
    const { rule } = await this.get<{ rule: { key: string; name: string; htmlDesc?: string; mdDesc?: string; descriptionSections?: { key: string; content: string }[] } }>(
      "api/rules/show",
      { key, organization: this.options.organization }
    );
    const html = rule.descriptionSections?.map((s) => s.content).join("\n") || rule.htmlDesc || rule.mdDesc || "";
    return { key: rule.key, name: rule.name, description: stripHtml(html) };
  }

  async issuesByRule(ruleKey: string): Promise<SonarIssue[]> {
    return this.searchIssues({ componentKeys: this.options.projectKey, rules: ruleKey });
  }

  /** The pull request's last analysis: quality gate status and analysed commit; undefined before the first analysis. */
  async pullRequestAnalysis(pullRequest: number): Promise<PullRequestAnalysis | undefined> {
    const body = await this.get<{ pullRequests: Array<{ key: string; status?: { qualityGateStatus?: QualityGateStatus }; commit?: { sha?: string } }> }>(
      "api/project_pull_requests/list",
      { project: this.options.projectKey }
    );
    const pr = body.pullRequests.find((p) => p.key === String(pullRequest));
    if (!pr) return undefined;
    return { qualityGate: pr.status?.qualityGateStatus ?? "NONE", ...(pr.commit?.sha ? { commit: pr.commit.sha } : {}) };
  }

  /** Open issues of `rule` in `file` in the pull request's analysis. */
  async issuesOnPullRequest(pullRequest: number, file: string, rule: string): Promise<SonarIssue[]> {
    return this.searchIssues({ componentKeys: `${this.options.projectKey}:${file}`, rules: rule, pullRequest: String(pullRequest) });
  }
}

export interface LineRange {
  readonly file: string;
  readonly fromLine: number;
  readonly toLine: number;
}

export type SonarLookup =
  | {
      readonly status: "found";
      readonly issueKey: string;
      readonly ruleKey: string;
      /** The issue's file, relative to the project. */
      readonly file: string;
      readonly message: string;
      readonly createdDaysAgo: number;
      /** Absent when the rule details could not be read; `ruleNote` says why. */
      readonly rule?: SonarRule;
      readonly ruleNote?: string;
    }
  | { readonly status: "not_checked"; readonly reason: string };

/**
 * Looks for an open SonarQube issue on the diagnosed lines. Never throws: when SonarQube has no data
 * (no token, no analysis yet, no issue on those lines, an error) the answer is "not_checked" with the reason.
 */
export async function lookupIssue(sonar: SonarClient | undefined, ranges: readonly LineRange[], now: () => Date = () => new Date()): Promise<SonarLookup> {
  if (!sonar) return { status: "not_checked", reason: "SonarQube is not configured" };
  if (ranges.length === 0) return { status: "not_checked", reason: "the diagnosis named no lines" };
  let issue: SonarIssue | undefined;
  try {
    for (const r of ranges) {
      issue = (await sonar.issuesForLines(r.file, r.fromLine, r.toLine))[0];
      if (issue) break;
    }
  } catch (err) {
    return { status: "not_checked", reason: `SonarQube lookup failed: ${(err as Error).message}` };
  }
  if (!issue) {
    return { status: "not_checked", reason: `SonarQube has no open issue on ${ranges.map((r) => `${r.file}:${r.fromLine}-${r.toLine}`).join(", ")}` };
  }
  const createdDaysAgo = Math.max(0, Math.floor((now().getTime() - Date.parse(issue.creationDate)) / 86_400_000));
  const found = { status: "found" as const, issueKey: issue.key, ruleKey: issue.rule, file: issue.file, message: issue.message, createdDaysAgo };
  try {
    return { ...found, rule: await sonar.rule(issue.rule) };
  } catch (err) {
    return { ...found, ruleNote: `rule details not available: ${(err as Error).message}` };
  }
}
