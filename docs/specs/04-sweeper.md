# 04 · Sweeper: same rule, every other place

Plain code plus the SonarQube API (src/sweep/).

- Trigger: an incident whose fix passed all checks AND that had a SonarQube rule key.
- Ask SonarQube for every open issue of that rule key in the project. Exclude the incident's own issue and any issue already in the ledger.
- Each sibling becomes a sweep item in the ledger and its own Omega workflow run, with the same fix → verify → PR steps.
- Siblings have no production crash. Ask Tirion for a test that shows the risky case when one is possible. If no reproducing test can be written, record check 1 as not_checked with the reason, and rely on checks 3 and 4.
- One branch and one PR per sibling: `sedena/<incident-id>-sweep-<n>`.
- Before starting each item, check the night's budget (spec 06). If it is used up, leave the remaining items "waiting" for the next night.

## Done when
A passed incident with a rule key queues its siblings, and each sibling goes through the Fixer and the Verifier into its own PR or "left_for_you". Tests use a fake SonarQube with a fixed issue list.
