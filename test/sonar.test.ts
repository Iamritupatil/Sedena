import { describe, expect, it } from "vitest";
import { lookupIssue, SonarClient, type Fetch } from "../src/tools/sonar.ts";

type Route = (url: URL) => { status?: number; body: unknown };

function fakeFetch(route: Route): { fetch: Fetch; urls: URL[]; auth: string[] } {
  const urls: URL[] = [];
  const auth: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    urls.push(url);
    auth.push(new Headers(init?.headers).get("authorization") ?? "");
    const { status = 200, body } = route(url);
    return new Response(JSON.stringify(body), { status });
  }) as Fetch;
  return { fetch: f, urls, auth };
}

const client = (f: Fetch) => new SonarClient({ host: "https://sonarcloud.io", token: "tok", organization: "org", projectKey: "org_shop", fetch: f });

const ISSUES = {
  issues: [
    { key: "AX1", rule: "typescript:S3981", component: "org_shop:src/routes/cart.ts", line: 12, textRange: { startLine: 12, endLine: 12 }, message: "length is always >= 0", creationDate: "2026-12-10T08:00:00+0000" },
    { key: "AX2", rule: "typescript:S108", component: "org_shop:src/routes/cart.ts", line: 40, message: "empty block", creationDate: "2026-12-01T08:00:00+0000" }
  ]
};
const RULE = { rule: { key: "typescript:S3981", name: "Collection sizes should not be compared to negative values", descriptionSections: [{ key: "root_cause", content: "<p>The size of a collection is always <code>&gt;= 0</code>.</p>" }] } };

describe("SonarClient", () => {
  it("finds open issues on a file and line range, with the token as a bearer header", async () => {
    const { fetch, urls, auth } = fakeFetch(() => ({ body: ISSUES }));
    const issues = await client(fetch).issuesForLines("src/routes/cart.ts", 10, 16);
    expect(issues.map((i) => i.key)).toEqual(["AX1"]);
    expect(issues[0]).toMatchObject({ file: "src/routes/cart.ts", line: 12, rule: "typescript:S3981" });
    expect(urls[0]!.pathname).toBe("/api/issues/search");
    expect(Object.fromEntries(urls[0]!.searchParams)).toMatchObject({ componentKeys: "org_shop:src/routes/cart.ts", organization: "org", resolved: "false" });
    expect(auth[0]).toBe("Bearer tok");
  });

  it("reads rule details as plain text, open issues by rule, a PR's analysis and its issues", async () => {
    const PRS = { pullRequests: [{ key: "6", status: { qualityGateStatus: "ERROR" } }, { key: "7", status: { qualityGateStatus: "OK" }, commit: { sha: "abc" } }] };
    const { fetch, urls } = fakeFetch((url) =>
      url.pathname === "/api/rules/show" ? { body: RULE } : url.pathname === "/api/project_pull_requests/list" ? { body: PRS } : { body: ISSUES }
    );
    const sonar = client(fetch);
    expect(await sonar.rule("typescript:S3981")).toEqual({ key: "typescript:S3981", name: RULE.rule.name, description: "The size of a collection is always >= 0 ." });
    expect((await sonar.issuesByRule("typescript:S3981")).length).toBe(2);
    expect(urls[1]!.searchParams.get("rules")).toBe("typescript:S3981");
    expect(await sonar.pullRequestAnalysis(7)).toEqual({ qualityGate: "OK", commit: "abc" });
    expect(await sonar.pullRequestAnalysis(6)).toEqual({ qualityGate: "ERROR" });
    expect(await sonar.pullRequestAnalysis(8)).toBeUndefined();
    expect(urls[2]!.searchParams.get("project")).toBe("org_shop");
    await sonar.issuesOnPullRequest(7, "src/routes/cart.ts", "typescript:S3981");
    expect(Object.fromEntries(urls[5]!.searchParams)).toMatchObject({ pullRequest: "7", rules: "typescript:S3981", componentKeys: "org_shop:src/routes/cart.ts" });
  });

  it("handles long unclosed tags, empty tags, whitespace runs, and trailing host slashes in linear time", async () => {
    const edgeHtml = `<>a${"<".repeat(20_000)}b${" ".repeat(20_000)}c\n  \n  d`;
    const edgeRule = { rule: { key: "typescript:S1", name: "Edge", htmlDesc: edgeHtml } };
    const { fetch, urls } = fakeFetch(() => ({ body: edgeRule }));
    const sonar = new SonarClient({
      host: `https://sonarcloud.io${"/".repeat(20_000)}`,
      token: "tok",
      organization: "org",
      projectKey: "org_shop",
      fetch
    });
    const parsed = await sonar.rule("typescript:S1");
    expect(parsed.description).toBe(`<>a${"<".repeat(20_000)}b c\nd`);
    expect(urls[0]!.origin).toBe("https://sonarcloud.io");
  });

  it("throws with the status when SonarQube refuses", async () => {
    const { fetch } = fakeFetch(() => ({ status: 401, body: { errors: [] } }));
    await expect(client(fetch).issuesByRule("x")).rejects.toThrow(/answered 401/);
  });
});

describe("lookupIssue", () => {
  const ranges = [{ file: "src/routes/cart.ts", fromLine: 10, toLine: 16 }];
  const now = () => new Date("2026-12-20T09:00:00Z");

  it("returns the issue key, rule key, days since creation and the rule", async () => {
    const { fetch } = fakeFetch((url) => (url.pathname === "/api/rules/show" ? { body: RULE } : { body: ISSUES }));
    expect(await lookupIssue(client(fetch), ranges, now)).toMatchObject({
      status: "found",
      issueKey: "AX1",
      ruleKey: "typescript:S3981",
      file: "src/routes/cart.ts",
      createdDaysAgo: 10,
      rule: { name: RULE.rule.name }
    });
  });

  it("keeps the issue when only the rule details are missing", async () => {
    const { fetch } = fakeFetch((url) => (url.pathname === "/api/rules/show" ? { status: 404, body: {} } : { body: ISSUES }));
    const result = await lookupIssue(client(fetch), ranges, now);
    expect(result).toMatchObject({ status: "found", ruleKey: "typescript:S3981", ruleNote: expect.stringContaining("404") });
  });

  it("answers not_checked, never throws, when there is no data", async () => {
    const empty = fakeFetch(() => ({ body: { issues: [] } }));
    expect(await lookupIssue(client(empty.fetch), ranges, now)).toEqual({ status: "not_checked", reason: "SonarQube has no open issue on src/routes/cart.ts:10-16" });

    const down = fakeFetch(() => ({ status: 404, body: { errors: [{ msg: "Project not found" }] } }));
    expect(await lookupIssue(client(down.fetch), ranges, now)).toMatchObject({ status: "not_checked", reason: expect.stringContaining("404") });

    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as Fetch;
    expect(await lookupIssue(client(offline), ranges, now)).toMatchObject({ status: "not_checked", reason: expect.stringContaining("fetch failed") });

    expect(await lookupIssue(undefined, ranges, now)).toEqual({ status: "not_checked", reason: "SonarQube is not configured" });
    expect(await lookupIssue(client(empty.fetch), [], now)).toMatchObject({ status: "not_checked" });
  });
});
