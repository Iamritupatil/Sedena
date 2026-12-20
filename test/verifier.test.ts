import { describe, expect, it } from "vitest";
import type { PullRequestAnalysis, SonarClient, SonarIssue } from "../src/tools/sonar.ts";
import { qualityGateCheck } from "../src/verify/verifier.ts";

const ISSUE = { key: "AX1", rule: "typescript:S3981", file: "src/cart.ts" };
const fast = { timeoutMs: 100, intervalMs: 10, sleep: async () => undefined };

/** A SonarQube that answers each poll from the list in turn (repeating the last), with these open PR issues. */
function sonar(polls: Array<PullRequestAnalysis | undefined | Error>, open: SonarIssue[] = []) {
  let n = 0;
  const client = {
    pullRequestAnalysis: async () => {
      const answer = polls[Math.min(n++, polls.length - 1)];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    issuesOnPullRequest: async () => open
  };
  return { client: client as unknown as SonarClient, polls: () => n };
}

describe("qualityGateCheck (check 4)", () => {
  it("passes when the gate is OK for the pushed commit and the issue is gone", async () => {
    const s = sonar([undefined, { qualityGate: "OK", commit: "old" }, { qualityGate: "OK", commit: "abc" }]);
    expect(await qualityGateCheck(s.client, { pullRequest: 1, commit: "abc", issue: ISSUE }, fast)).toEqual({ status: "passed", output: expect.stringContaining("no open typescript:S3981 issue") });
    expect(s.polls()).toBe(3);
  });

  it("fails when the gate is ERROR, or the issue is still open on the PR", async () => {
    expect((await qualityGateCheck(sonar([{ qualityGate: "ERROR", commit: "abc" }]).client, { pullRequest: 1, commit: "abc", issue: ISSUE }, fast)).status).toBe("failed");
    const open = [{ key: "AX9", rule: ISSUE.rule, file: ISSUE.file, line: 3, message: "m", creationDate: "" }];
    const still = await qualityGateCheck(sonar([{ qualityGate: "OK", commit: "abc" }], open).client, { pullRequest: 1, commit: "abc", issue: ISSUE }, fast);
    expect(still).toEqual({ status: "failed", output: expect.stringContaining("still open in src/cart.ts: AX9") });
  });

  it("is not_checked, never passed, without SonarQube, without an issue key, or on timeout", async () => {
    expect(await qualityGateCheck(undefined, { pullRequest: 1, commit: "abc", issue: ISSUE }, fast)).toEqual({ status: "not_checked", output: "SonarQube is not configured" });
    expect((await qualityGateCheck(sonar([{ qualityGate: "OK", commit: "abc" }]).client, { pullRequest: 1, commit: "abc" }, fast)).status).toBe("not_checked");

    const never = sonar([{ qualityGate: "OK", commit: "other" }]);
    const timedOut = await qualityGateCheck(never.client, { pullRequest: 1, commit: "abc", issue: ISSUE }, fast);
    expect(timedOut).toEqual({ status: "not_checked", output: expect.stringMatching(/timed out .*not abc/) });
    expect(never.polls()).toBe(11);

    const erroring = await qualityGateCheck(sonar([new Error("answered 503")]).client, { pullRequest: 1, commit: "abc", issue: ISSUE }, fast);
    expect(erroring).toEqual({ status: "not_checked", output: expect.stringContaining("answered 503") });
  });
});
