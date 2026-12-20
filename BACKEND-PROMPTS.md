# Sedena · Backend prompts for Tirion

Paste each prompt into Tirion started in E:\projects\Sedena. One at a time. Before each: `/clear`, then set the model shown. After each: check the result, then commit and push.

Model guide (to save credits): **Opus/strong** for 02, 03, 05. **Sonnet/cheaper** for 01, 01b, 04, 06, 07, 08. Effort: medium, or high for 03 and 05.

---

## ✅ 00 · Spike (done)

## 01 · Demo shop  (cheaper model)
```text
Read docs/specs/README.md and docs/specs/01-demo-shop.md, then build spec 01 exactly, inside demo-shop/. Stop when the shop runs, its tests pass, each planted bug crashes on its trigger, and the traffic script works.
```

## 01b · Two SonarQube projects  (cheaper model)
First do the human steps at the top of docs/specs/01b-sonar-monorepo.md (sonarcloud.io monorepo setup, SONAR_TOKEN secret in GitHub).
```text
Read docs/specs/01b-sonar-monorepo.md and build the Tirion part. Then tell me exactly what to check on sonarcloud.io after I push.
```
After pushing: check both projects on sonarcloud.io, then:
```text
SonarQube's "Sedena demo shop" project now shows these issues: <paste rule keys and files>. Fill the rule keys into demo-shop/docs/BUGS.md, and replace any planted bug SonarQube did not flag.
```

## 02 · Core loop  (strong model)
```text
Read docs/specs/README.md and docs/specs/02-core-loop.md, then build spec 02 exactly. The watched app is demo-shop/ in this repo. The Fixer's worktree must reuse demo-shop's installed node_modules (link it), because the Tirion worker has no network. Use the Tirion headless command and the Omega checkpointing from the Spike section in docs/PLAN.md. Report what works end to end.
```
Test by hand: start the shop, start Sedena, trigger bug A once, and check a PR appears.

## 03 · Verifier  (strong model, effort high)
```text
Read docs/specs/03-verifier.md and build it on top of spec 02. Every check result is recorded as passed, failed or not_checked, never guessed. Show me the anti-cheat tests with both cheating and clean diffs.
```

## 04 · Sweeper  (cheaper model)
```text
Read docs/specs/04-sweeper.md and build it on top of specs 02 and 03. Reuse the Fixer and Verifier; don't duplicate them.
```

## 05 · Resume and pull-the-plug  (strong model, effort high)
```text
Read docs/specs/05-resume.md and build it. Then run scripts/pull-the-plug.ps1 three times in a row and show me the output proving no step, PR or message was repeated.
```

## 06 · Reporter, cost meter, budget  (cheaper model)
```text
Read docs/specs/06-reporter.md and build it. Numbers come only from the ledger. Show me a report generated from a test ledger.
```

## 07 · Night scripts  (cheaper model)
```text
Read docs/specs/07-night.md and build it. Then do a FAST=1 practice run and show me the run log and the report.
```

## 08 · Court dashboard and Roman edict report  (cheaper model, only if time)
```text
Read docs/specs/08-court-dashboard.md and build it. Show me / and /report working with a test ledger.
```

---

## Fix-up prompts (use whenever something breaks)

Tests failing:
```text
npm test fails with this output: <paste>. Find the real cause and fix it. Don't skip, delete or weaken any test.
```

SonarQube quality gate failed on main:
```text
SonarQube Cloud reports these issues on main for the "Sedena" project: <paste>. Fix each properly (no NOSONAR, no exclusions, no gate changes), then run the tests and typecheck.
```

A command errors:
```text
Running <command> gives this error: <paste>. Explain the cause in two sentences and fix it.
```

Practice run problems:
```text
During the practice run this happened: <describe, paste runs/night-*.jsonl lines>. Find why and fix it so it can't happen during the 6-hour run.
```

Final README (Tuesday/Wednesday):
```text
Update README.md: remove "planned" labels for parts that now work, link the SonarQube Cloud project, link the official run log in runs/ and the report, add a "Tools used" section (Tirion wrote all code; Claude helped with planning, specs and reviews; Framer for the website design), and explain that demo-shop's bugs were written on purpose and its traffic was simulated while the agents' work is real. Keep every claim true.
```

---

## Using another AI to debug (Gemini, ChatGPT)
Paste CONTEXT.md first, then:
```text
I'm building this with Tirion (all code must be written by Tirion). Don't write code for me to paste. Explain what this error means and write me a short prompt I can give Tirion to fix it: <paste the error and the command>.
```
