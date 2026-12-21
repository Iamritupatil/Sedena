/** GitHub: push a branch, find a pull request by branch name, create one, update its body. */
import { execOk, execProcess, type Exec } from "./exec.ts";
import type { Fetch } from "./sonar.ts";

export interface GitHubOptions {
  readonly token: string;
  /** owner/name */
  readonly repo: string;
  readonly apiBaseUrl?: string;
  readonly gitRemoteUrl?: string;
  readonly fetch?: Fetch;
  readonly exec?: Exec;
}

export interface PullRequest {
  readonly number: number;
  readonly url: string;
  readonly state: string;
}

interface RawPull {
  number: number;
  html_url: string;
  state: string;
}

const toPull = (p: RawPull): PullRequest => ({ number: p.number, url: p.html_url, state: p.state });

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return end === value.length ? value : value.slice(0, end);
}

export class GitHubClient {
  private readonly options: GitHubOptions;
  private readonly fetch: Fetch;
  private readonly exec: Exec;

  constructor(options: GitHubOptions) {
    this.options = options;
    this.fetch = options.fetch ?? fetch;
    this.exec = options.exec ?? execProcess;
  }

  private async api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const base = stripTrailingSlashes(this.options.apiBaseUrl ?? process.env["GITHUB_API_URL"] ?? "https://api.github.com");
    const res = await this.fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.options.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body === undefined ? {} : { "content-type": "application/json" })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000)
    });
    if (!res.ok) throw new Error(`GitHub ${method} ${path} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return (await res.json()) as T;
  }

  /**
   * Pushes the commit checked out in `cwd` to `branch` on the repository, replacing what is there (the branch
   * belongs to Sedena). The token goes in an HTTP header through git's environment, never in arguments or URLs,
   * and git's credential helpers are switched off, so stored credentials of another account are never used.
   */
  async pushBranch(cwd: string, branch: string): Promise<void> {
    const basic = Buffer.from(`x-access-token:${this.options.token}`).toString("base64");
    const remote = this.options.gitRemoteUrl ?? process.env["GITHUB_GIT_REMOTE"] ?? `https://github.com/${this.options.repo}.git`;
    await execOk(this.exec, "git", ["push", "--force", remote, `HEAD:refs/heads/${branch}`], {
      cwd,
      env: {
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
        GIT_CONFIG_KEY_1: "credential.helper",
        GIT_CONFIG_VALUE_1: ""
      }
    });
  }

  /** The newest pull request (open or closed) whose head is `branch`, if any. */
  async findPullRequest(branch: string): Promise<PullRequest | undefined> {
    const owner = this.options.repo.split("/")[0]!;
    const head = encodeURIComponent(`${owner}:${branch}`);
    const pulls = await this.api<RawPull[]>("GET", `/repos/${this.options.repo}/pulls?head=${head}&state=all&per_page=1`);
    return pulls[0] ? toPull(pulls[0]) : undefined;
  }

  async createPullRequest(input: { title: string; body: string; head: string; base: string }): Promise<PullRequest> {
    return toPull(await this.api<RawPull>("POST", `/repos/${this.options.repo}/pulls`, input));
  }

  async updatePullRequestBody(number: number, body: string): Promise<PullRequest> {
    return toPull(await this.api<RawPull>("PATCH", `/repos/${this.options.repo}/pulls/${number}`, { body }));
  }

  async closePullRequest(number: number): Promise<PullRequest> {
    return toPull(await this.api<RawPull>("PATCH", `/repos/${this.options.repo}/pulls/${number}`, { state: "closed" }));
  }

  async mergePullRequest(
    number: number,
    options: { readonly mergeMethod?: "merge" | "squash" | "rebase"; readonly commitTitle?: string } = {}
  ): Promise<{ readonly merged: boolean; readonly sha?: string; readonly message: string }> {
    const body: Record<string, string> = {};
    if (options.mergeMethod) body["merge_method"] = options.mergeMethod;
    if (options.commitTitle) body["commit_title"] = options.commitTitle;
    return this.api<{ merged: boolean; sha?: string; message: string }>(
      "PUT",
      `/repos/${this.options.repo}/pulls/${number}/merge`,
      Object.keys(body).length > 0 ? body : undefined
    );
  }

  async defaultBranch(): Promise<string> {
    return (await this.api<{ default_branch: string }>("GET", `/repos/${this.options.repo}`)).default_branch;
  }
}
