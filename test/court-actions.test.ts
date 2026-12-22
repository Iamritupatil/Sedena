import { mkdtempSync, readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Ledger } from "../src/ledger/ledger.ts";
import {
  handleApproveVerified,
  handleCustomOrder,
  handleFixAll,
  handleLeaveWaiting,
  isLocalhostRequest,
  isLoopbackAddress
} from "../src/report/court-actions.ts";
import type { SonarClient } from "../src/tools/sonar.ts";

const tmpRuns = () => join(mkdtempSync(join(tmpdir(), "sedena-court-actions-")), "runs");

function fakeReq(opts: { remoteAddress?: string; host?: string; origin?: string; referer?: string }): IncomingMessage {
  const headers: Record<string, string> = {};
  if (opts.host !== undefined) headers["host"] = opts.host;
  if (opts.origin !== undefined) headers["origin"] = opts.origin;
  if (opts.referer !== undefined) headers["referer"] = opts.referer;
  return {
    socket: opts.remoteAddress !== undefined ? { remoteAddress: opts.remoteAddress } : undefined,
    headers
  } as unknown as IncomingMessage;
}

describe("court-actions security & handlers", () => {
  it("rejects non-loopback sockets, non-localhost Host headers, bracketed/malformed hosts, and cross-site Origin/Referer", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("192.168.1.5")).toBe(false);

    // Valid loopback requests (including bracketed IPv6 Host, origin=null, localhost Referer)
    expect(isLocalhostRequest(fakeReq({ remoteAddress: "127.0.0.1", host: "[::1]:8787" }))).toBe(true);
    expect(isLocalhostRequest(fakeReq({ remoteAddress: "::1", host: "localhost:8787", origin: "null", referer: "http://localhost:8787/court" }))).toBe(true);

    // Non-loopback remoteAddress
    expect(isLocalhostRequest(fakeReq({ remoteAddress: "203.0.113.5", host: "localhost:8787" }))).toBe(false);

    // Non-localhost or malformed bracketed Host
    expect(isLocalhostRequest(fakeReq({ remoteAddress: "127.0.0.1", host: "evil.com:8787" }))).toBe(false);
    expect(isLocalhostRequest(fakeReq({ remoteAddress: "127.0.0.1", host: "[::1" }))).toBe(false);

    // Invalid or non-localhost Origin
    expect(isLocalhostRequest(fakeReq({ remoteAddress: "127.0.0.1", host: "127.0.0.1:8787", origin: "not-a-url" }))).toBe(false);
    expect(isLocalhostRequest(fakeReq({ remoteAddress: "127.0.0.1", host: "127.0.0.1:8787", origin: "https://attacker.test" }))).toBe(false);

    // Invalid or non-localhost Referer
    expect(isLocalhostRequest(fakeReq({ remoteAddress: "127.0.0.1", host: "127.0.0.1:8787", referer: "not-a-url" }))).toBe(false);
    expect(isLocalhostRequest(fakeReq({ remoteAddress: "127.0.0.1", host: "127.0.0.1:8787", referer: "https://attacker.test/page" }))).toBe(false);
  });

  it("validates custom order payloads and handles missing enqueue dep", async () => {
    const runsDir = tmpRuns();
    for (const badPayload of [undefined, {}, { order: null }, { order: 42 }, { order: "" }, { order: "   \t\n " }]) {
      const res = await handleCustomOrder({ runsDir }, badPayload as { order?: unknown });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ ok: false, error: "order must be a non-empty string" });
    }

    const longOrder = `  ghp_1234567890abcdef1234567890abcdef123456 ${"x".repeat(1200)} `;
    const resNoRunner = await handleCustomOrder({ runsDir, now: () => new Date("2026-12-21T07:00:00Z") }, { order: longOrder });
    expect(resNoRunner.status).toBe(200);
    expect(resNoRunner.body["runnerActive"]).toBe(false);
    expect(String(resNoRunner.body["order"]).length).toBe(1000);
    expect(String(resNoRunner.body["order"])).not.toContain("ghp_1234567890");

    const resWithRunner = await handleCustomOrder({ runsDir, enqueue: () => {} }, { order: "Hold merges" });
    expect(resWithRunner.status).toBe(200);
    expect(resWithRunner.body["runnerActive"]).toBe(true);
    expect(readFileSync(join(runsDir, "court-orders.jsonl"), "utf8")).toContain("Hold merges");
  });

  it("handles fix-all with missing enqueue dep, empty eligible list, open items, and investigate_error reset", async () => {
    const runsDir = tmpRuns();
    const ledger = new Ledger(runsDir);

    // Missing enqueue dep -> 503 even on empty ledger
    const missingDep = await handleFixAll({ runsDir });
    expect(missingDep.status).toBe(503);
    expect(missingDep.body["eligible"]).toEqual([]);

    // Empty eligible list with enqueue present -> 200 empty message
    const queued: string[] = [];
    const emptyOk = await handleFixAll({ runsDir, enqueue: (id) => queued.push(id) });
    expect(emptyOk.status).toBe(200);
    expect(emptyOk.body).toMatchObject({ ok: true, queued: [] });

    // Open item stays open without resetting evidence; failed item with investigate_error drops investigate step
    await ledger.create({
      id: "inc-open",
      kind: "incident",
      state: "open",
      stepsDone: ["investigate"],
      evidence: { investigate: { diagnosis: { cause: "c", files: [], lines: [] }, sonar: { status: "not_checked", reason: "n" } } }
    });
    await ledger.create({
      id: "inc-bad-inv",
      kind: "incident",
      state: "failed",
      stepsDone: ["investigate", "fix_1"],
      evidence: { investigate: {}, investigate_error: "timed out", fix_1: {} }
    });

    const res = await handleFixAll({ runsDir, enqueue: (id) => queued.push(id) });
    expect(res.status).toBe(200);
    expect(queued.sort((a, b) => a.localeCompare(b))).toEqual(["inc-bad-inv", "inc-open"]);
    expect((await ledger.get("inc-bad-inv"))?.stepsDone).toEqual([]);
    expect((await ledger.get("inc-open"))?.stepsDone).toEqual(["investigate"]);
  });

  it("handles approve-verified missing deps, empty candidates, missing PR numbers, non-pr_opened states, and gate recheck edge cases", async () => {
    const runsDir = tmpRuns();
    const ledger = new Ledger(runsDir);

    // Missing github dep -> 503
    expect((await handleApproveVerified({ runsDir })).status).toBe(503);
    // Missing sonar dep on recheckGate -> 503
    expect((await handleApproveVerified({ runsDir }, { recheckGate: true })).status).toBe(503);

    // Empty candidates -> 200
    const fakeGh = { mergePullRequest: vi.fn(async (n: number) => ({ merged: true, sha: `s-${n}`, message: "ok" })) };
    const emptyApprove = await handleApproveVerified({ runsDir, github: fakeGh });
    expect(emptyApprove.status).toBe(200);
    expect(emptyApprove.body).toMatchObject({ ok: true, merged: [], refused: [] });

    const fakeSonar = {
      pullRequestAnalysis: vi.fn(async () => ({ qualityGate: "OK", commit: "c1" })),
      issuesOnPullRequest: vi.fn(async () => [])
    } as unknown as SonarClient;
    const emptyRecheck = await handleApproveVerified({ runsDir, sonar: fakeSonar }, { recheckGate: true });
    expect(emptyRecheck.status).toBe(200);
    expect(emptyRecheck.body).toMatchObject({ ok: true, rechecked: [] });

    // Items exercising every refusal and PR-number parsing branch
    await ledger.create({
      id: "inc-no-pr",
      kind: "incident",
      state: "pr_opened",
      stepsDone: ["investigate", "fix_1", "verify_1", "pr_1"]
    });
    await ledger.create({
      id: "inc-checking-passed",
      kind: "incident",
      state: "checking_gate",
      prUrl: "https://github.com/o/shop/pull/55",
      stepsDone: ["investigate", "fix_1", "verify_1", "pr_1", "gate_1"],
      evidence: {
        gate_1: { qualityGate: { status: "passed", output: "OK" } }
      }
    });
    await ledger.create({
      id: "inc-left-for-you",
      kind: "incident",
      state: "left_for_you",
      prUrl: "https://github.com/o/shop/pull/56"
    });
    await ledger.create({
      id: "inc-attempt2-ok",
      kind: "incident",
      state: "pr_opened",
      prUrl: "https://github.com/o/shop/pull/57",
      evidence: {
        fix_2: { commit: "c57" },
        pr_2: { url: "https://github.com/o/shop/pull/57" },
        gate_2: { qualityGate: { status: "passed", output: "OK" } }
      }
    });

    // Recheck gate on inc-checking-passed skips because fix_1.commit is missing
    const recheckMissingCommit = await handleApproveVerified(
      { runsDir, sonar: fakeSonar },
      { recheckGate: true, itemIds: ["inc-checking-passed"] }
    );
    expect(recheckMissingCommit.status).toBe(200);
    expect(recheckMissingCommit.body["rechecked"]).toEqual([
      { id: "inc-checking-passed", status: "not_checked", output: "missing PR number or fix commit in ledger" }
    ]);

    // Approve merges inc-attempt2-ok (#57 extracted from prUrl) and refuses the other 3 with exact reasons
    const approveRes = await handleApproveVerified({ runsDir, github: fakeGh });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body["merged"]).toEqual([{ id: "inc-attempt2-ok", prNumber: 57, url: "https://github.com/o/shop/pull/57" }]);
    expect(approveRes.body["refused"]).toEqual(
      expect.arrayContaining([
        { id: "inc-no-pr", reason: "no pull request number recorded" },
        { id: "inc-checking-passed", prNumber: 55, reason: "item state is 'checking_gate' (must be 'pr_opened')" },
        { id: "inc-left-for-you", prNumber: 56, reason: "item is in state 'left_for_you'" }
      ])
    );
  });

  it("handles leave-waiting when no deferrable items exist and with itemIds filter", async () => {
    const runsDir = tmpRuns();
    const ledger = new Ledger(runsDir);

    const emptyLeave = await handleLeaveWaiting({ runsDir });
    expect(emptyLeave.status).toBe(200);
    expect(emptyLeave.body).toMatchObject({ ok: true, deferred: [] });

    await ledger.create({ id: "inc-1", kind: "incident", state: "open" });
    await ledger.create({ id: "inc-2", kind: "incident", state: "waiting" });

    const filteredLeave = await handleLeaveWaiting({ runsDir }, { itemIds: ["inc-2"] });
    expect(filteredLeave.status).toBe(200);
    expect(filteredLeave.body["deferred"]).toEqual(["inc-2"]);
    expect((await ledger.get("inc-1"))?.state).toBe("open");
    expect((await ledger.get("inc-2"))?.state).toBe("left_for_human");
  });
});
