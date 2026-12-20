# Sedena · Project context (handoff file)

Give this whole file to any AI assistant (Gemini, ChatGPT, Claude) before asking for help, so it knows the project.

## The hackathon
- **Night Shift** by WeMakeDevs, sponsored by Sonar and Future AGI. Page: https://www.wemakedevs.org/hackathons/nightshift
- **Deadline: Wednesday, 23 December 2026, 11:59 PM IST.** Aim to submit by 8 PM.
- **Qualify (all required):**
  1. Built with **Tirion** (Sonar's coding agent). Tirion must be the main tool; list any other AI tools in the README.
  2. Repo connected to **SonarQube Cloud**, quality gate **passing on main**. Don't change or weaken the gate. It must pass on real code.
  3. Agents run on **Omega** (Future AGI's framework, packages @future-agi/omega-core / omega-sdk / omega-memory; never install from the @omega npm scope).
  4. Agents run **unattended for 6+ hours** during the hackathon, with a log in runs/. Answering a question from the agents counts as touching them.
  5. **Pull-the-plug test:** kill mid-job, restart, it continues and repeats no finished work. Judges may run it themselves.
  6. **Demo video ≤ 3 min** showing Tirion building, the agents working, and the pull-the-plug test.
  7. Public repo, open-source license (MIT), README, no secrets. Fill in the feedback form when submitting.
  8. No employer code, data or secrets. No faked logs or staged demos.
- **Scoring (100):** Tirion + SonarQube use 25 · Omega use 25 · tools working together 20 · would a real team run it 20 · video 10. "Best" level = Omega agents hand every code change to Tirion and nothing merges until SonarQube passes it. That is exactly Sedena.
- **Bonus prize:** best morning report (honest, clear, fun). Our plan: the Roman edict scroll (spec 08).

## What Sedena is
Overnight AI agents that fix tonight's production bug, then every other place SonarQube flagged with the same rule. Pitch: "SonarQube tells you what could break. Production tells you what did break. Sedena connects the two while you sleep."

Six agents, Roman theme (office names):
| Agent | Roman name | Kind | Job |
| --- | --- | --- | --- |
| Watcher | Vigil | plain code, no model | POST /ingest, mask personal data, fingerprint, drop repeats, one incident per new error |
| Investigator | Quaestor | Omega agent, small model | finds cause and lines, asks SonarQube if those lines had an open issue and which rule |
| Fixer | Faber | Tirion headless, Omega worker | in a fresh git worktree: reproducing test first, then smallest fix |
| Verifier | Censor | plain code | 4 checks (fails before, passes after, full suite, PR quality gate + issue gone) + anti-cheat; one retry then "left for you" |
| Sweeper | Aedile | plain code + SonarQube API | every other open issue of the same rule goes back through Fixer and Verifier |
| Reporter | Scriba | Omega agent | 07:00 report from the ledger only, Telegram, Roman edict page |

The three pillars: Omega runs the night (workflows, checkpoints, resume, schedule). SonarQube decides (what to fix, where else, when it's done). Tirion writes every line of code.

## Repo and machine setup
- **One repo:** github.com/Iamritupatil/Sedena (public, MIT).
  - repo root = agents (src/, test/, scripts/), Node 22 + TypeScript + Vitest
  - web/ = website (Astro), built by Tirion, deploys to Vercel with Root Directory "web"
  - demo-shop/ = the sample app Sedena watches (Express + TS), with planted bugs that SonarQube flags (disclosed in the README)
  - docs/specs/ = build specs 00–08; docs/PLAN.md written by Tirion; AGENTS.md = rules Tirion reads every session
- **SonarQube Cloud:** organization `iamritupatil` (EU). Plan: two projects from one repo (spec 01b): "Sedena" (everything except demo-shop/, must pass) and "Sedena demo shop" (only demo-shop/, its bugs are the point). Analysis via GitHub Actions with a SONAR_TOKEN secret.
- **Windows PC, C: drive full: keep everything on E:.**
  - Projects: E:\projects\Sedena
  - Tirion (terminal app): E:\Tirion\bin, data in E:\Tirion\home (TIRION_HOME)
  - Omega data: E:\Omega (OMEGA_HOME)
  - npm global tools: E:\npm-global; npm cache: E:\npm-cache; temp: E:\Temp
  - Page file moved to E:
- **Git:** this repo uses the personal GitHub account Iamritupatil with the personal email (set per repo; the global default is a work account, so always run `git config user.email` in any new repo).
- **PowerShell 5:** no `&&`. Run commands one per line. Use Git Bash for bash scripts.

## How we work
- Tirion writes all code. Planning, specs and reviews came from Claude (list this in the README). Website design: Framer.
- Each step: start Tirion in E:\projects\Sedena → `/clear` → pick model → paste a short prompt that points at a spec file → check → commit and push yourself.
- Long pastes get cut off in the terminal: always point Tirion at a file instead.
- Tirion settings in use: Access "Workspace" (Auto mode's reviewer also spends credits); sandbox hides credentials from commands; E:\npm-cache allowed for the sandbox.
- Useful Tirion commands: /model, /effort, /clear, /compact, /context, /diff, /sessions, /resume, /cost, /config, /worktree new <name>, /side <question>, Esc twice = stop a turn.

## Status (20 Dec 2026)
- ✅ **Build complete (Specs 00–08 + Website):**
  - `web/` (Astro website) complete.
  - `demo-shop/` (Express + TypeScript shop with 4 planted bugs + `scripts/traffic.ts` `FAST=1` mode): 2 test files, 8 tests passing.
  - `src/` (Watcher, Investigator, Fixer, Verifier + anti-cheat, Sweeper, Crash-safe Omega checkpoints/resume, Cost meter + `NIGHT_BUDGET_USD`, Reporter + 07:00 scheduler + Telegram `📜 ACTA DIURNA`, Court live dashboard `GET /` + Roman edict UI `GET /report`, CLI `start | status | report | check`): `tsc --noEmit` clean, 22 test files, 109 tests passing.
  - `scripts/*.ps1` and `scripts/*.sh`: `kill-test`, `pull-the-plug`, `judge-demo`, `start-night` (all `.ps1` verified under Windows PowerShell 5.1).
  - `.github/workflows/sonarqube.yml`: configured with the two case-sensitive SonarCloud project keys (`Iamritupatil_Sedena` excluding `demo-shop/**`, and the demo-shop SonarCloud project scanning `demo-shop/`).
- ⏳ **Next (before submission):**
  - Update `.env` `GITHUB_TOKEN` with `Contents: Read and write` + `Pull requests: Read and write` on `Iamritupatil/Sedena` (and trigger SonarCloud analysis on the demo-shop project / set `SONAR_PROJECT_KEY` appropriately).
  - Run the 6-hour official night shift (`runs/`), fill real numbers + video/PR links into `README.md`, record the <= 3 min demo video, and submit.
- Known notes from build & live practice run: Omega saves checkpoints between steps (each step is idempotent); Fixer worktrees junction/symlink `demo-shop/node_modules` because Tirion has no network; `SEDENA_INGEST_URL` is stripped in `runTirion` and `runTests` so worktree tests never report to live `/ingest`; Vitest and headless Tirion must run outside Tirion's Windows OS sandbox (`spawn EPERM` inside it).

## Schedule
- Sun 20 Dec: specs 01, 01b, 02.
- Mon 21 Dec: specs 03, 04, 05, 06. Night: 2-hour practice run (FAST=1).
- Tue 22 Dec: fix what broke, spec 07 (+ 08 if time). Code freeze by evening. Night: official run 22:00 → 06:00.
- Wed 23 Dec: commit runs/ logs and report, put real numbers in README and website, record video, submit by 20:00 IST.

## README must include before submitting
What the agents do and how to run them; the SonarQube Cloud project link; the official night's log in runs/; "Tools used: Tirion (all code), Claude (planning, specs, reviews), Framer (website design)"; a note that demo-shop's bugs were written on purpose and traffic was simulated, while the agents' work is real and unscripted.
