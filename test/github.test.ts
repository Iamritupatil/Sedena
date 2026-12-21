import { describe, expect, it } from "vitest";
import type { Exec, ExecOptions } from "../src/tools/exec.ts";
import { GitHubClient } from "../src/tools/github.ts";
import type { Fetch } from "../src/tools/sonar.ts";

interface Req {
  method: string;
  url: string;
  body?: unknown;
  auth: string;
}

function fakeFetch(answer: (req: Req) => unknown): { fetch: Fetch; reqs: Req[] } {
  const reqs: Req[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const req: Req = {
      method: init?.method ?? "GET",
      url: String(input),
      auth: new Headers(init?.headers).get("authorization") ?? "",
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {})
    };
    reqs.push(req);
    return new Response(JSON.stringify(answer(req)), { status: 200 });
  }) as Fetch;
  return { fetch: f, reqs };
}

describe("GitHubClient", () => {
  it("finds a pull request by branch name", async () => {
    const { fetch, reqs } = fakeFetch(() => [{ number: 5, html_url: "https://github.com/o/shop/pull/5", state: "open" }]);
    const gh = new GitHubClient({ token: "tok", repo: "o/shop", fetch });
    expect(await gh.findPullRequest("sedena/inc-1")).toEqual({ number: 5, url: "https://github.com/o/shop/pull/5", state: "open" });
    expect(reqs[0]!.url).toBe("https://api.github.com/repos/o/shop/pulls?head=o%3Asedena%2Finc-1&state=all&per_page=1");
    expect(reqs[0]!.auth).toBe("Bearer tok");
  });

  it("answers undefined when no pull request has that branch", async () => {
    const { fetch } = fakeFetch(() => []);
    expect(await new GitHubClient({ token: "t", repo: "o/shop", fetch }).findPullRequest("x")).toBeUndefined();
  });

  it("creates a pull request, updates its body, and reads the default branch", async () => {
    const { fetch, reqs } = fakeFetch((req) => (req.url.endsWith("/repos/o/shop") ? { default_branch: "main" } : { number: 9, html_url: "u", state: "open" }));
    const gh = new GitHubClient({ token: "t", repo: "o/shop", fetch });
    await gh.createPullRequest({ title: "T", body: "B", head: "sedena/inc-1", base: "main" });
    await gh.updatePullRequestBody(9, "B2");
    await gh.closePullRequest(9);
    expect(await gh.defaultBranch()).toBe("main");
    expect(reqs[2]).toMatchObject({ method: "PATCH", url: "https://api.github.com/repos/o/shop/pulls/9", body: { state: "closed" } });
    expect(reqs[0]).toMatchObject({ method: "POST", url: "https://api.github.com/repos/o/shop/pulls", body: { title: "T", body: "B", head: "sedena/inc-1", base: "main" } });
    expect(reqs[1]).toMatchObject({ method: "PATCH", url: "https://api.github.com/repos/o/shop/pulls/9", body: { body: "B2" } });
  });

  it("merges a pull request and throws when GitHub refuses", async () => {
    const { fetch, reqs } = fakeFetch(() => ({ merged: true, sha: "deadbeef", message: "Pull Request successfully merged" }));
    const gh = new GitHubClient({ token: "t", repo: "o/shop", fetch });
    expect(await gh.mergePullRequest(9, { mergeMethod: "squash", commitTitle: "fix: cart" })).toEqual({
      merged: true,
      sha: "deadbeef",
      message: "Pull Request successfully merged"
    });
    expect(reqs[0]).toMatchObject({
      method: "PUT",
      url: "https://api.github.com/repos/o/shop/pulls/9/merge",
      body: { merge_method: "squash", commit_title: "fix: cart" }
    });

    const refuseFetch = (async () => new Response("not mergeable", { status: 405 })) as Fetch;
    await expect(new GitHubClient({ token: "t", repo: "o/shop", fetch: refuseFetch }).mergePullRequest(9)).rejects.toThrow(/answered 405/);
  });

  it("pushes HEAD to the branch with the token in git's environment, never in the arguments", async () => {
    const calls: Array<{ args: readonly string[]; options: ExecOptions }> = [];
    const exec: Exec = async (_c, args, options) => {
      calls.push({ args, options });
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    await new GitHubClient({ token: "secret-token", repo: "o/shop", exec }).pushBranch("/w", "sedena/inc-1");
    expect(calls[0]!.args).toEqual(["push", "--force", "https://github.com/o/shop.git", "HEAD:refs/heads/sedena/inc-1"]);
    expect(calls[0]!.args.join(" ")).not.toContain("secret-token");
    expect(calls[0]!.options.env?.["GIT_CONFIG_VALUE_0"]).toBe(`AUTHORIZATION: basic ${Buffer.from("x-access-token:secret-token").toString("base64")}`);
    expect(calls[0]!.options.env).toMatchObject({ GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_1: "credential.helper", GIT_CONFIG_VALUE_1: "", GIT_TERMINAL_PROMPT: "0" });
  });

  it("strips long trailing slashes from apiBaseUrl", async () => {
    const { fetch, reqs } = fakeFetch(() => ({ default_branch: "main" }));
    const gh = new GitHubClient({ token: "t", repo: "o/shop", apiBaseUrl: `https://gh.local${"/".repeat(20_000)}`, fetch });
    expect(await gh.defaultBranch()).toBe("main");
    expect(reqs[0]!.url).toBe("https://gh.local/repos/o/shop");
  });

  it("throws with the status when GitHub refuses", async () => {
    const f = (async () => new Response("bad", { status: 422 })) as Fetch;
    await expect(new GitHubClient({ token: "t", repo: "o/shop", fetch: f }).defaultBranch()).rejects.toThrow(/answered 422/);
  });
});
