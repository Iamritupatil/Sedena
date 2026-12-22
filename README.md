<!-- Before submitting: replace every <...> placeholder with real values from your build and the official night. -->

<p align="center">
  <img src="SEDENA (1).svg" alt="Sedena: fixes tonight's bug, then every place with the same bug" width="100%">
</p>

<p align="center">
  <a href="https://sonarcloud.io/summary/new_code?id=Iamritupatil_Sedena"><img src="https://sonarcloud.io/api/project_badges/measure?project=Iamritupatil_Sedena&metric=alert_status" alt="Quality Gate Status"></a>
  <img src="https://img.shields.io/badge/built%20with-Tirion-5468ff" alt="Built with Tirion">
  <img src="https://img.shields.io/badge/runs%20on-Omega-111827" alt="Runs on Omega">
  <img src="https://img.shields.io/badge/node-%E2%89%A522.18-339933?logo=node.js&logoColor=white" alt="Node 22.18 or later">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  <a href="https://www.wemakedevs.org/hackathons/nightshift"><img src="https://img.shields.io/badge/Night%20Shift-hackathon-7c3aed" alt="Night Shift hackathon"></a>
</p>

<p align="center">
  <b><a href="<VIDEO_URL>">▶ Demo video</a></b> ·
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#%EF%B8%8F-why-you-can-trust-it">Why you can trust it</a> ·
  <a href="runs/">The 6-hour run log</a> ·
  <a href="https://sonarcloud.io/project/overview?id=Iamritupatil_Sedena">SonarQube project</a>
</p>

<br>

> **SonarQube tells you what _could_ break. Production tells you what _did_ break.**
> **Sedena connects the two while you sleep.**

<br>

## 🌙 The problem

Two things are true in almost every codebase:

- **Bugs reach production at night**, and nobody sees them until users complain in the morning.
- **The SonarQube backlog is long and nobody reads it**, because nothing says which warnings will actually hurt.

Often the bug that broke production was already sitting in that backlog. Sedena uses the first problem to solve the second.

## ✨ What Sedena does

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🔥 Puts out the fire</h3>
      An error comes in. Sedena finds the cause, writes a test that <b>reproduces</b> it, has Tirion fix it, and <b>proves</b> the fix.
    </td>
    <td width="33%" valign="top">
      <h3>🛡️ Prevents the next ones</h3>
      It asks SonarQube <i>"did you flag this line?"</i>, takes the rule behind the bug, and fixes <b>every other place</b> with the same bug.
    </td>
    <td width="33%" valign="top">
      <h3>☀️ Hands over in the morning</h3>
      One honest message: what was fixed, what was prevented, what failed, and what it cost. You approve the PRs.
    </td>
  </tr>
</table>

Nothing merges until SonarQube passes it **and** you approve it.

<details>
<summary><b>📨 See the morning report</b> (layout example)</summary>

<br>

```text
Sedena · Night of <date>

🔥 Fires put out: <n>
   checkout: crash for <n> shoppers at <time>
   SonarQube flagged this line on <date>, <n> days before it broke
   Proof: test failed before, passes after · all tests pass · Sonar gate passed → PR #<n>

🛡️ Fires prevented: <n> of <n>
   same rule found in <n> other places · <n> fixed and checked → PRs #<n>–#<n>

🙋 Left for you: <n>
   <file:line> · tests failed twice · <reason>

🕵️ Caught myself: <n> fix rejected for swallowing the error, redone properly
🔌 System: stopped at <time>, resumed at <time> from sweep item <n>, nothing repeated
😴 Woke you: 0 times · 💸 Cost: $<n> · idle <h>h <m>m at $0

👉 Needs you: approve <n> PRs · look at <n> item
```

</details>

## 🧭 How it works

```mermaid
flowchart LR
    shop["🛒 Demo shop<br/>real bugs in code"] -- errors --> watcher

    subgraph sedena["🌙 Sedena · six agents on Omega"]
        direction LR
        watcher["👀 Watcher<br/>no model · $0"] --> investigator["🔎 Investigator<br/>finds the cause"]
        investigator --> fixer["🛠️ Fixer · Tirion<br/>repro test, then fix"]
        fixer --> verifier["✅ Verifier<br/>4 checks + anti-cheat"]
        verifier -- "fixed · same rule" --> sweeper["🧹 Sweeper<br/>every other place"]
        sweeper -- "each sibling" --> fixer
        ledger[("📒 Ledger<br/>evidence + checkpoints")] --> reporter["📝 Reporter<br/>evidence only"]
    end

    sonar["📊 SonarQube Cloud"] -- "flagged?" --> investigator
    sonar -- "issues by rule" --> sweeper
    verifier -- "PR + gate" --> github["🐙 GitHub"]
    reporter -- "07:00" --> telegram["📨 Telegram"]

    classDef accent fill:#e0e7ff,stroke:#4f46e5,stroke-width:2px,color:#1e1b4b
    class sweeper accent
```

| | Agent | Kind | Job |
| :-: | --- | --- | --- |
| 👀 | **Watcher** | Plain code, no model | Scrubs personal data, fingerprints each error, drops repeats, opens one incident per new error |
| 🔎 | **Investigator** | Omega agent, small model | Finds the cause and the lines, asks SonarQube whether those lines already had an open issue and which rule |
| 🛠️ | **Fixer** | Tirion, headless, as an Omega worker | Writes a test that reproduces the error, then the smallest fix, in its own git worktree |
| ✅ | **Verifier** | Plain code | Proves the fix with four checks and an anti-cheat scan; one retry, then it stops |
| 🧹 | **Sweeper** | Plain code + SonarQube API | Finds every other open issue of the same rule and sends each one back through the Fixer |
| 📝 | **Reporter** | Omega agent | Writes the morning report from the ledger's evidence only, never from what agents claim |

> [!NOTE]
> Every code change goes through Tirion, every change ends as a pull request, and nothing is ever pushed to `main`.

## 🛡️ Why you can trust it

A fix counts only when the Verifier proves four things with its own code:

| # | Check | What it proves |
| :-: | --- | --- |
| 1 | The reproducing test **fails** before the fix | The bug was real, and the test catches it |
| 2 | The same test **passes** after the fix | The bug is gone |
| 3 | The **full test suite** passes | Nothing else broke |
| 4 | The PR's **SonarQube quality gate** passes and the original issue is gone | SonarQube agrees |

**🕵️ Anti-cheat.** A fix is rejected if it skips or deletes a test, weakens an assertion, swallows the error in an empty `catch`, adds `// NOSONAR`, or touches files outside the diagnosis. Every rejection is logged and shown in the morning report.

**📒 Honest reporting.** The report reads only recorded evidence. A check that did not run is reported as *not checked*. Items that failed twice are listed as *left for you*, with the reason.

**🔐 Hard limits.** Least-privilege tokens (one repo, contents and pull requests). Personal data masked before it reaches a model, a PR or a message. No questions to a human during the night.

## 🔌 Pull the plug: it carries on where it stopped

Each incident and each sweep item is its own Omega workflow run. Every finished step is saved to disk before the next one starts, so a kill at any moment keeps the last checkpoint whole.

After a restart:

- ✔️ items already `done` are skipped
- ↪️ the item in progress resumes at the step it was on
- 🔁 steps with side effects are safe to repeat: the worktree is reset before Tirion runs, and a PR is looked up by branch name before one is created

```bash
./scripts/pull-the-plug.sh
```

> [!TIP]
> The script starts Sedena, kills it with `kill -9` in the middle of a sweep, restarts it, and prints what resumed and what was **not** repeated.

## 💸 $0 while nothing is wrong

| | |
| --- | --- |
| 😴 **Idle is free** | The Watcher is plain code. No model runs until a new error arrives |
| ♻️ **Repeats are free** | A repeated error only raises a counter; an error from an earlier night reuses its stored diagnosis from Omega memory |
| 🪶 **Cheap first** | A small model for the Investigator and Reporter; Tirion only for code |
| 🧢 **Capped** | A nightly budget (`NIGHT_BUDGET_USD`). When it is reached, remaining items wait for the next night |

## 🚀 Quick start

**You need:** Node.js 22.18+ · [Tirion](https://www.tirioncode.com/docs/) connected to a model and to SonarQube (`/config vortex`) · a [SonarQube Cloud](https://sonarcloud.io) project for the watched repo · a GitHub fine-grained token for that repo (Contents + Pull requests) · a Telegram bot token and chat id.

```bash
git clone https://github.com/iamritupatil/sedena.git
cd sedena
npm install
cp .env.example .env      # fill in your values
npm start                 # 🌙 the night shift begins
```

Then point your app's error handler at Sedena:

```http
POST http://localhost:8787/ingest
Content-Type: application/json

{ "service": "shop-api", "level": "error", "message": "...", "stack": "...", "url": "/checkout", "count": 1 }
```

### 🧑‍⚖️ For judges: the whole flow in about two minutes

```bash
./scripts/judge-demo.sh
```

It starts the demo shop and Sedena in fast mode, triggers one real bug, and kills and restarts Sedena halfway through the sweep so you can watch it resume.

<details>
<summary><b>⚙️ Configuration</b></summary>

<br>

| Variable | What it is |
| --- | --- |
| `GITHUB_TOKEN` | Fine-grained token for the watched repo |
| `GITHUB_REPO` | `owner/name` of the watched repo |
| `WATCHED_REPO_DIR` | Local path to the watched app folder (e.g. `demo-shop`) |
| `SONAR_TOKEN` | SonarQube Cloud token |
| `SONAR_PROJECT_KEY` | Project key of the watched app (e.g. `Iamritupatil_sedena-demo-shop`) |
| `SONAR_ORG` | SonarQube Cloud organization |
| `OMEGA_MODEL` | Model for Investigator and Reporter, as `vendor:model` (e.g. `google:gemini-4-hydrogen`) |
| `GEMINI_API_KEY` | Google Gemini API key used by Omega (and Tirion if not stored) |
| `TIRION_MODEL` | Model passed to headless Tirion (`--build-base-model`) |
| `TIRION_PROVIDER` | Tirion provider profile (`google` for Gemini models) |
| `TELEGRAM_BOT_TOKEN` | Bot that sends the morning report |
| `TELEGRAM_CHAT_ID` | Where the report goes |
| `NIGHT_BUDGET_USD` | Spending cap per night (default `3`) |
| `INGEST_PORT` | Port for `/ingest` and the court dashboard (`/` and `/report`, default `8787`) |

</details>

## 📓 How the official night was run

> [!IMPORTANT]
> So you know exactly what you are looking at:
> - Sedena watched **[demo-shop/](demo-shop/)**, a small Express + TypeScript shop API inside this repository with its own SonarQube Cloud project ([`Iamritupatil_sedena-demo-shop`](https://sonarcloud.io/project/overview?id=Iamritupatil_sedena-demo-shop)).
> - **The traffic was simulated:** `demo-shop/scripts/traffic.ts` played shoppers all night with varied inputs.
> - **The bugs were written into `demo-shop/` on purpose**, as real code paths that real requests trigger, using patterns SonarQube flags.
> - **The agents' work was real and unscripted.** No result in the log was written by hand.

**Run window:** <start> to <end> IST, <date>, untouched · **Log:** [runs/](runs/) · **Real-world check:** <one real alert from a personal app, and what happened>

| 🌙 The night in numbers | |
| --- | --: |
| Incidents | <n> |
| …where SonarQube had already flagged the line | <n> |
| Sibling issues found by the Sweeper | <n> |
| Fixes that passed all four checks | <n> |
| Fixes rejected by the anti-cheat | <n> |
| Left for a human | <n> |
| Restarts and resumes | <n> |
| Model cost | $<n> |

## 🧰 Built with Tirion, run on Omega

**Tirion wrote this project.** Every module was built in Tirion sessions with SonarQube connected, and the issues SonarQube raised were fixed in those sessions (you can see them in the video). At night, Tirion is also the only thing that changes code: Sedena runs it headless (`tirion --prompt`) in a clean worktree per item.

**Omega runs the night:**

| Omega feature | Used for | Cookbook reference |
| --- | --- | --- |
| Workflows with checkpoints and resume | One run per incident and per sweep item | [39 · crash-safe workflow](https://github.com/future-agi/omega/tree/main/examples/cookbook/39-crash-safe-workflow) |
| Command-line coding agent as a worker | Running Tirion in a sandbox, keys kept out | [52 · supervise CLI subagents](https://github.com/future-agi/omega/tree/main/examples/cookbook/52-supervise-cli-subagents) |
| Solver and verifier pattern | Fixer and Verifier | [46 · planner, solver, verifier](https://github.com/future-agi/omega/tree/main/examples/cookbook/46-planner-solver-verifier-team) |
| Scheduled runs | The 07:00 morning report | [41 · nightly scheduled agent](https://github.com/future-agi/omega/tree/main/examples/cookbook/41-nightly-scheduled-agent) |
| Memory | Reusing past diagnoses | `@future-agi/omega-memory` |

## ✅ Night Shift requirements

| Requirement | Where to see it |
| --- | --- |
| Built with Tirion | Video 0:15–0:40 · commit history |
| SonarQube quality gate passing on `main` | Badge at the top · [SonarQube project](https://sonarcloud.io/project/overview?id=Iamritupatil_Sedena) |
| Agents run on Omega | `src/workflow/` · `src/report/` · `src/runner.ts` |
| 6+ hours unattended, with a log | [runs/](runs/) |
| Pull-the-plug test | `scripts/pull-the-plug.sh` · video 1:35–2:05 |
| Agents read SonarQube and act on it | Investigator and Sweeper |
| Every code change through Tirion, nothing merged until SonarQube passes | Fixer · Verifier · PR quality gate checks |

<details>
<summary><b>🗂️ Repo structure</b></summary>

<br>

```text
src/
├─ cli.ts               start | status | report | check
├─ config.ts            loads and validates .env / environment settings
├─ runner.ts            sequential item queue, sweep trigger, budget cap
├─ status.ts            `sedena status` summary formatter
├─ ingest/              POST /ingest + court HTTP routes (GET /, /api/status, /report)
├─ safety/scrub.ts      masks personal data and tokens
├─ watcher/             error fingerprinting + new error → incident
├─ workflow/            incident/sweep Omega workflow + Investigator
├─ tools/               SonarQube, Tirion headless, git worktree, GitHub, tests
├─ verify/              checks 1–4 and the anti-cheat scan
├─ sweep/               queues sibling SonarQube issues by rule
├─ ledger/              item JSON records and append-only night run log
├─ cost/                cost meter and NIGHT_BUDGET_USD enforcement
├─ report/              morning report, court dashboard, Roman edict UI, scheduler, Telegram
└─ resume/              crash-recovery analyzer
demo-shop/              watched Express + TypeScript shop with planted bugs + traffic script
web/                    Astro project website
test/                   Vitest unit & integration suite
scripts/                pull-the-plug · judge-demo · start-night (.ps1 and .sh)
runs/                   run logs and morning reports
docs/                   architecture, night checklist, specs, and status
```

</details>

## ⚠️ Limitations

- Sedena fixes bugs that leave a stack trace in your own code. Problems in infrastructure, data or third-party services are reported, not fixed.
- Not every production bug has a matching SonarQube rule. When none matches, the report says so and the sweep is skipped.
- Sweep items have no production crash to reproduce. Where Tirion can't write a test for the risky case, the proof is the test suite plus SonarQube only, and the report says so.
- Tested on TypeScript and JavaScript projects with a Vitest or Jest suite.

## 🙏 Tools used

- **Tirion** (main tool): all code in this repo
- **Claude** (claude.ai): planning, architecture specs, and the initial draft of this README
- **Framer**: website design

## 📄 License

[MIT](LICENSE)

<br>

<p align="center">
  <sub>Made for <a href="https://www.wemakedevs.org/hackathons/nightshift">Night Shift</a> by WeMakeDevs, sponsored by Sonar and Future AGI.<br>Fix the fire. Then fix the next ones. 🌙</sub>
</p>
