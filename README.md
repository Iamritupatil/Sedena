<div align="center">

<img src="SEDENA 1.svg" alt="Sedena: fixes tonight's bug, then every place with the same bug" width="100%" />

# Sedena

**Fixes tonight's bug, then every place with the same bug.**

[![Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=Iamritupatil_Sedena&metric=alert_status)](https://sonarcloud.io/project/overview?id=Iamritupatil_Sedena)
[![Built with Tirion](https://img.shields.io/badge/Built%20with-Tirion-1f2937)](https://github.com/tirioncode/tirion)
[![Runs on Omega](https://img.shields.io/badge/Runs%20on-Omega-1f2937)](https://github.com/future-agi/omega)
[![License](https://img.shields.io/badge/License-MIT-blue)](LICENSE)

[Watch the demo](https://youtu.be/cnrorsCvdrI) · [Morning report](https://sedena.vercel.app/demo/report.html) · [Website](https://sedena.vercel.app) · [Pull the plug](#pull-the-plug-yourself) · [Run log](runs/) · [SonarQube project](https://sonarcloud.io/project/overview?id=Iamritupatil_Sedena)

<a href="https://youtu.be/cnrorsCvdrI"><img src="https://img.youtube.com/vi/cnrorsCvdrI/maxresdefault.jpg" alt="Watch the Sedena demo" width="480" /></a>

</div>

SonarQube tells you what could break. Production tells you what did break. Sedena connects the two while you sleep.

When your app crashes at night, Sedena finds the cause, has Tirion write a test and a fix, checks the fix, and opens a pull request. Then it looks up the SonarQube rule behind the bug and fixes the other places that break the same rule. In the morning you read the report and decide what gets merged.

We also ran it on [six open-source libraries we didn't write](#sedena-on-libraries-we-didnt-write). It fixed five of the six crashes, with none of them planted, and left the sixth for a person.

## Can you leave it running?

That is the question Sedena is built around. This is what it does when something goes wrong:

| If this happens | Sedena does this | See it |
|---|---|---|
| It is stopped in the middle of a job | Continues from the last saved step and does not repeat finished work | [Stopped mid-fix, with times](#sedena-fixed-itself), [try it yourself](#pull-the-plug-yourself) |
| Tirion writes a bad fix | Rejects it. The new test must fail on the old code and pass on the fix, and the full suite must pass | Results are in every PR, like [#7](https://github.com/Iamritupatil/Sedena/pull/7) |
| Tirion stops with an error | Throws that attempt away and tries once more from the original code. If that fails too, it leaves the bug for you | [Second try worked](runs/srt-vtt-parser/), [both tries failed](runs/node-emoji/) |
| The SonarQube gate fails | Sends the reasons back to Tirion for one more try. If that fails too, it closes the PR and leaves the bug for you | [Tests](test/item-workflow.test.ts). No fix was rejected in the six-hour run |
| SonarQube cannot confirm a fix | Marks it "not checked" and "Approve verified" will not merge it | [#15](https://github.com/Iamritupatil/Sedena/pull/15), [#16](https://github.com/Iamritupatil/Sedena/pull/16) |
| A fix cheats, for example by deleting a test | The anti-cheat scan rejects it | [Tests](test/anticheat.test.ts) |
| The same crash arrives again and again | Groups it into one incident, with no model cost | 2,328 crashes became 4 incidents |
| The night's budget runs out | New jobs wait for the next night | [Tests](test/sweeper.test.ts). The run used $1.40 of $3.00 |

Nothing reaches `main` until a person approves it.

## The night crew

Six roles, and Omega is part of every one. Three use an AI model (the Reporter only for its optional summary). In the other three, plain code makes every decision, so a model can't talk them into a bad one. The Verifier also asks an Omega agent for a second opinion, but that agent can only object, never approve.

| Role | Roman name | Job | Type | How Omega is involved |
|---|---|---|---|---|
| Watcher | Vigil | Takes in crashes, removes secrets, groups repeats | Plain code | Starts one workflow per new crash |
| Investigator | Quaestor | Finds the cause and the matching SonarQube issue | Omega agent | Agent inside the workflow |
| Fixer | Faber | Writes a failing test and a small patch in its own Git worktree | Tirion, headless | Saved workflow step |
| Verifier | Censor | Runs four checks and an anti-cheat scan | Plain code, plus an Omega reviewer that can only object | Saved workflow step, with the reviewer agent inside it |
| Sweeper | Aedile | Queues every open issue with the same SonarQube rule | Plain code | One workflow per matching issue |
| Reporter | Scriba | Writes the morning report, *Acta Diurna*, from the recorded evidence | Plain code, optional Omega agent summary | Omega schedule |

```mermaid
flowchart LR
    A[Crash] --> B[Find cause]
    B --> C[Tirion fix]
    C --> D[Verify]
    D --> E[PR + gate]
    E --> F[You approve]
    D -.->|one retry| C
    E -.->|gate fails, one retry| C
    E -.->|same rule, other files| C
```

### One crash, six roles

This is one crash from the [six-hour run](#the-six-hour-run), with times in UTC. The bug was planted in our demo shop. Finding it and fixing it was not scripted.

| Time | Role | What happened | Proof |
|---|---|---|---|
| 14:03:03 | Watcher | Caught `TypeError: Cannot read properties of undefined (reading 'stock')` and opened one incident. The 711 repeats that followed cost nothing | [line 499](runs/night-2026-12-21.jsonl#L499) |
| 14:03:07 | Investigator | Its Omega agent found an error that was created but never thrown, and matched it to a SonarQube issue | [line 504](runs/night-2026-12-21.jsonl#L504) |
| 14:04:50 | Fixer | Tirion wrote a failing test and a small fix | [line 519](runs/night-2026-12-21.jsonl#L519) |
| 14:04:53 | Verifier | The test failed on the old code and passed on the fix. The full suite passed | [line 522](runs/night-2026-12-21.jsonl#L522) |
| 14:04:57 | Verifier | Opened [#11](https://github.com/Iamritupatil/Sedena/pull/11) and waited for SonarQube. The gate passed at 14:07:00 | [line 524](runs/night-2026-12-21.jsonl#L524), [checks in the PR](https://github.com/Iamritupatil/Sedena/pull/11) |
| 14:07:01 | Sweeper | Found the same rule broken in three other files and queued them | [line 554](runs/night-2026-12-21.jsonl#L554) |
| 14:16:17 | Fixer and Verifier | All three had a tested pull request: [#12](https://github.com/Iamritupatil/Sedena/pull/12), [#13](https://github.com/Iamritupatil/Sedena/pull/13), [#14](https://github.com/Iamritupatil/Sedena/pull/14) | [line 676](runs/night-2026-12-21.jsonl#L676) |
| Next day | Reporter | Put all of it in the morning report | [Report](https://sedena.vercel.app/demo/report.html) |

One crash became four pull requests in about 13 minutes. A person approved all four.

## How the tools work together

- **Tirion writes every fix.** The other roles never edit the watched app's code.
- **SonarQube decides what can merge.** "Approve verified" in the courtroom merges only PRs whose gate passed and whose original issue is gone. No result counts as "not checked", never as passed.
- **Omega keeps the work going.** Each incident is one Omega workflow with a checkpoint after every step, so a restart continues from the last finished step.

### What a fix has to pass

| Check | Needed |
|---|---|
| 1. New test on the old code | Fails |
| 2. Same test on the fix | Passes |
| 3. Full test suite | Passes |
| 4. SonarQube gate on the PR | Passes, and the original issue is gone |

The anti-cheat scan rejects skipped or deleted tests, weaker assertions, empty `catch` blocks, `NOSONAR` comments and edits outside the diagnosed files. After two rejected attempts, Sedena leaves the bug for you and says so in the report.

If checks 1 to 3 and the scan pass, an Omega reviewer agent reads the diff and answers one question: does this fix the cause, or only hide the crash? An objection counts only if it names a changed line and an input that still goes wrong. It can send a fix back, but it can't turn a failed check into a pass. We added it after the six-hour run, so that run's report doesn't show it.

## The six-hour run

21 December 2026, 11:59 to 18:03 UTC. The logs are in [`runs/`](runs/).

| | |
|---|---:|
| Normal shop requests | 42,348 |
| Crashes received | 2,328 |
| Unique incidents | 4 (99.8% were repeats) |
| Pull requests opened | 10 ([#7](https://github.com/Iamritupatil/Sedena/pull/7) to [#16](https://github.com/Iamritupatil/Sedena/pull/16)) |
| Same-rule issues fixed | 6 of 6 |
| Check 4 (SonarQube) during the run | 8 passed, 2 not checked |
| Merged from the courtroom | 8 |
| Model cost | $1.40 of a $3.00 budget |
| Heartbeats | 364, one a minute |

**What to know about this run**

- Sedena watched [`demo-shop/`](demo-shop/), a small Express app in this repo. We planted the bugs and simulated the shoppers. The investigations and fixes were not scripted.
- Sedena was stopped once at 12:02:34, before the first crash, and started again at 12:03:05. The shop traffic then ran for six hours without a break ([`traffic.out.log`](runs/traffic.out.log)).
- [#15](https://github.com/Iamritupatil/Sedena/pull/15) and [#16](https://github.com/Iamritupatil/Sedena/pull/16) passed the SonarQube gate, but SonarQube had never flagged those two lines. Sedena could not confirm that an original issue was gone, so it marked check 4 "not checked" and did not merge them. Both are still open for a person to decide.
- The 25h 53m uptime in the video includes the hours Sedena was switched off before the report was opened the next day.

Every log line carries the hash of the line before it, so an edited line breaks the chain. Check it yourself:

```bash
node src/cli.ts verify-log --runs-dir runs
```

The first line is the hash check. The counts under it are rebuilt from the log: 2,328 errors, 4 incidents, 10 PRs, $1.4005.

Uptime reads 8h 13m. That is the 6-hour run, plus about 2 hours the next day when Sedena was open for approving PRs. Check 4 reads `not_checked` because the log does not store gate results. Each PR shows its own SonarQube check.

## Sedena fixed itself

The demo shop's bugs were planted. This one wasn't: `node src/cli.ts --help` crashed Sedena's own command line. We noticed it while reviewing the project, sent the crash to Sedena, and let it watch its own code.

- The Investigator found the cause, and Tirion wrote a failing test and a small fix in 206 seconds.
- We stopped Sedena while Tirion was working. After the restart it went straight back to the fix, without investigating again (table below).
- The first three checks passed. SonarQube's gate passed too, but it had never flagged that line, so check 4 stayed "not checked".
- A person reviewed and merged it: [#23](https://github.com/Iamritupatil/Sedena/pull/23). It cost $0.17.

This is the restart in the log, with times in UTC:

| Time | What happened | Proof |
|---|---|---|
| 19:22:25 | The cause is found and saved. Tirion starts the fix | [line 9](runs/self-fix/night-2026-12-22.jsonl#L9) |
| 19:22:45 | We stop Sedena in the middle of the fix | [line 10](runs/self-fix/night-2026-12-22.jsonl#L10) |
| 19:29:15 | Sedena starts again and resumes the same job at the fix | [lines 14 and 15](runs/self-fix/night-2026-12-22.jsonl#L14-L15) |
| 19:32:44 | Tirion finishes the fix | [line 20](runs/self-fix/night-2026-12-22.jsonl#L20) |
| 19:33:54 | One pull request is opened, [#23](https://github.com/Iamritupatil/Sedena/pull/23) | [line 25](runs/self-fix/night-2026-12-22.jsonl#L25) |

You can see this fix in the [demo video at 0:19](https://youtu.be/cnrorsCvdrI?t=19). The log and the report are in [`runs/self-fix/`](runs/self-fix/). The first lines of that report were written by the Reporter, using its Omega agent.

## Sedena on libraries we didn't write

On 23 December 2026 we ran Sedena on forks of five open-source libraries, two at a time. We fed odd inputs to their current code until something crashed, then sent that crash to Sedena. We planted nothing.

| Library | Input that crashed it | Result | Crash to PR | Full test suite | Cost |
|---|---|---|---:|---|---:|
| [svgo](https://github.com/svg/svgo) | A style that stops halfway: `fill:red;stroke` | Fixed, [PR](https://github.com/Iamritupatil/svgo/pull/1) | 3 min 49 s | 525 passed, 3 skipped | $0.38 |
| [lockparse](https://github.com/43081j/lockparse) | A version 1 npm lockfile | Fixed, [PR](https://github.com/Iamritupatil/lockparse/pull/1) | 3 min 10 s | 36 passed | $0.25 |
| [check-geojson](https://github.com/placemark/check-geojson) | A `FeatureCollection` with no features list | Fixed, [PR](https://github.com/Iamritupatil/check-geojson/pull/1) | 1 min 49 s | 80 passed | $0.11 |
| [srt-vtt-parser](https://github.com/plussub/srt-vtt-parser) | A subtitle file cut off after an ID | Fixed on the second try, [PR](https://github.com/Iamritupatil/srt-vtt-parser/pull/1) | 3 min 39 s | 21 passed | $0.25 |
| [node-emoji](https://github.com/omnidan/node-emoji) | `search("+1")` | **Not fixed.** Tirion stopped with an error twice, so Sedena left it for a person | – | – | $0.36 |

- All five took 33 minutes and $1.36 in total. npm counts about 56 million downloads a week for svgo and 30 million for node-emoji.
- In each of the four PRs, the new test fails on the old code and passes on the fix. The Omega reviewer had no objection.
- **Check 4 (SonarQube) was "not checked" on all four during the run.** Sedena waited 10 minutes for each PR, but SonarQube had not analysed it. That is why none of them is merged.
- **We scanned the four PRs afterwards, and all four pass the SonarQube gate.** See the next table.
- The PRs are on our own forks. We have not sent anything to the original projects.
- The logs and reports are in [`runs/svgo/`](runs/svgo/), [`runs/lockparse/`](runs/lockparse/), [`runs/check-geojson/`](runs/check-geojson/), [`runs/srt-vtt-parser/`](runs/srt-vtt-parser/) and [`runs/node-emoji/`](runs/node-emoji/). All five pass `verify-log`, for example:

```bash
node src/cli.ts verify-log --runs-dir runs/svgo
```

You can see this run in the [demo video at 0:35](https://youtu.be/cnrorsCvdrI?t=35).

**SonarQube on the four fixes.** That evening we sent the same commits to SonarQube Cloud ourselves, with its official scanner and the standard "Sonar way" gate.

| Library | Gate | New issues | New code covered by tests |
|---|---|---:|---:|
| svgo | [Passed](https://sonarcloud.io/summary/new_code?id=Iamritupatil_svgo&pullRequest=1) | 0 | 81.8% |
| lockparse | [Passed](https://sonarcloud.io/summary/new_code?id=Iamritupatil_lockparse&pullRequest=1) | 0 | 100% |
| check-geojson | [Passed](https://sonarcloud.io/summary/new_code?id=Iamritupatil_check-geojson&pullRequest=1) | 0 | 100% |
| srt-vtt-parser | [Passed](https://sonarcloud.io/summary/new_code?id=Iamritupatil_srt-vtt-parser&pullRequest=1) | 0 | 100% |

The first scan failed the gate on three of them. We had not sent any test coverage, so SonarQube counted it as 0%. We ran each library's full test suite with coverage and scanned the same commits again, without changing any code. The run logs and reports still say "not checked", because we don't edit them.

### The first one: ultrahtml

[ultrahtml](https://github.com/natemoo-re/ultrahtml) is an open-source HTML parser. Astro uses it, and our website is built with Astro. We gave it broken HTML and found that `parse("</div>")` crashes. We didn't plant this bug. We sent the crash to Sedena on 23 December 2026 and let it work on [our fork](https://github.com/Iamritupatil/ultrahtml).

| | |
|---|---|
| Crashes sent | 2, grouped into 1 incident |
| First attempt | Tirion stopped with an error after 167 seconds. Sedena recorded it and tried again |
| Second attempt | One new line in `src/index.ts` and one new test |
| New test | Fails on the old code, passes on the fix |
| ultrahtml's full test suite | Passes |
| Omega reviewer | No objection |
| Check 4 (SonarQube) | **Not checked.** SonarQube had not analysed the PR within the 4 minutes Sedena waits |
| Working time and model cost | 8 min 32 s, $0.30 |
| Result | [Pull request #1](https://github.com/Iamritupatil/ultrahtml/pull/1) on our fork, waiting for a person |

The report puts the failed attempt and the missing SonarQube result first, under "What went wrong". The log and the report are in [`runs/ultrahtml/`](runs/ultrahtml/).

**This log has one broken link, and we left it as it is.** `verify-log --runs-dir runs/ultrahtml` says FAILED at line 44. We ran the report command in a second window while Sedena was still running, so two programs wrote to one log. Line 44 points back to line 42 instead of line 43. The whole job, from the crash to the pull request, is in lines 3 to 41, before the break. The check worked as it should: it caught our mistake.

## Pull the plug yourself

You need Node.js 22.18 or later and Git. No API keys: this test uses local stand-ins for GitHub, SonarQube and Tirion.

```bash
git clone https://github.com/Iamritupatil/Sedena.git
cd Sedena
npm install
bash scripts/pull-the-plug.sh
```

On Windows, run `powershell -File scripts/pull-the-plug.ps1` as the last step.

It starts Sedena, sends a crash, kills the process with `kill -9` in the middle of a job and starts it again. It ends with:

```text
pull-the-plug: PASS - nothing repeated, 0 duplicate PRs
```

## Run your own night shift

You also need [Tirion](https://github.com/tirioncode/tirion), a GitHub token that can push branches and open PRs, a SonarQube Cloud token and a Gemini API key.

1. Fork this repo and import it into SonarQube Cloud.
2. Install the shop and create your settings file:

   ```bash
   npm install --prefix demo-shop
   cp .env.example .env
   ```

3. Fill in `.env`. Point `GITHUB_REPO` at your fork, `WATCHED_REPO_DIR` at your local `demo-shop` folder, and the `SONAR_*` values at your own project.
4. Check the settings, then try a 15-minute practice run:

   ```bash
   node src/cli.ts check
   FAST=1 bash scripts/start-night.sh --runs-dir runs/practice
   ```

5. Start the six-hour night:

   ```bash
   bash scripts/start-night.sh
   ```

Two of the four planted bugs are already fixed on `main` by the run above, so a new night finds the other two.

While Sedena is running, open the report at `http://localhost:8787` and the courtroom at `http://localhost:8787/court`.

To watch your own app, send its crashes to `POST http://localhost:8787/ingest`. [`demo-shop/src/report.ts`](demo-shop/src/report.ts) shows how.

## Safety

- Every fix is a pull request. Sedena never pushes to `main`, and nothing merges until a person approves it.
- Secrets and personal data are removed from crashes before a model sees them.
- The night's budget is `NIGHT_BUDGET_USD`, $3 by default.
- An idle Sedena makes no model calls.

## Tests

```bash
npm test
```

More than 170 tests, with about 95% line coverage. The quality gate badge at the top is live.

## Limits

- It has been tested on the demo shop, on its own code and on forks of six open-source libraries, not on a real production app.
- It watches one repository at a time.
- It fixes sibling issues only when SonarQube has a rule for the bug.

## Built with

| Tool | Used for |
|---|---|
| **Tirion** | Main tool for building Sedena ([12 sessions, 1,518 tool calls](docs/BUILT-WITH-TIRION.md)), and the agent that writes every fix |
| **Omega** | Workflows, checkpoints, the Investigator, reviewer and Reporter agents, and the report schedule |
| **SonarQube Cloud** | Finding issues and gating every PR |
| Google Gemini | Model behind Omega and Tirion |
| Node.js, TypeScript, Express, Vitest | Runtime, demo shop and tests |
| Astro, Framer | Website |
| Claude | Planning, specs, reviews, finding the library crashes, this README and the demo video. Also a model inside Tirion early in the build |
| ElevenLabs | AI voice in the demo video |

More detail: [built with Tirion](docs/BUILT-WITH-TIRION.md) · [plan](docs/PLAN.md) · [specs](docs/specs/) · [night checklist](docs/NIGHT.md)

## License

[MIT](LICENSE)

---

<div align="center">

Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift), sponsored by Sonar and Future AGI.

*Fix the fire. Then fix every place it could happen again.*

</div>
