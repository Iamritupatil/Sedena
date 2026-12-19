# 03 · Verifier: four checks, anti-cheat, one retry

The Verifier is plain code (src/verify/). It decides, not the agent.

## The four checks (each recorded as passed / failed / not_checked, with output)
1. The new test FAILS on the base commit.
2. The new test PASSES on the fix.
3. The FULL suite passes on the fix.
4. The PR's SonarQube quality gate passes AND the original issue key is no longer open on the PR. Poll the PR analysis with a timeout; if it times out, record not_checked, never passed.

## Anti-cheat scan of the diff (src/verify/anticheat.ts)
Reject a fix that:
- deletes or skips a test (.skip, xit, describe.skip, it.only left in, a removed test file),
- weakens an assertion (fewer expect calls in a changed test, toEqual/toBe replaced by looser matchers such as toBeDefined or toBeTruthy),
- adds an empty catch block or a catch that only logs,
- adds NOSONAR or eslint-disable comments,
- changes files outside the diagnosis (the test file and the diagnosed files are allowed; package.json, lockfiles and config files are not).
Each rule has unit tests with real diff samples, both cheating and clean.

## Retry
- On any failed check or anti-cheat hit, run the Fixer once more with the failure reasons added to the prompt.
- After the second failure the item is marked "left_for_you" with the reasons, and the PR is not opened (or is closed if it was opened).
- Every rejection is written to the ledger and the run log with its reason, because the morning report shows them.

## Done when
Unit tests cover every check and every anti-cheat rule, and a hand-made cheating fix (an empty catch) is rejected, retried and recorded.
