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
- ✅ Website complete (web/), pushed. SonarQube connected; quality gate not computed yet (set New Code = 30 days, push again).
- ✅ Spec 00 spike: Omega checkpoint resume after kill -9 works (createWorkflowCheckpointer + FileWorkflowRunStore, app.runWorkflow on the same thread). Tirion headless works: `tirion --cd <cwd> --prompt - --mode build --access workspace --quiet [--build-base-model <model>]`.
- ⏳ Next: spec 01 (demo shop in demo-shop/), 01b (two SonarQube projects), 02 core loop, 03 Verifier, 04 Sweeper, 05 resume, 06 report, 07 night scripts, 08 court dashboard + Roman edict.
- Known notes from the spike: Omega saves only between steps (each step must be safe to repeat); the Fixer's worktree must reuse demo-shop's installed node_modules because the Tirion worker has no network; Vitest and Tirion child processes run outside Tirion's sandbox (approve the card).

## Schedule
- Sun 20 Dec: specs 01, 01b, 02.
- Mon 21 Dec: specs 03, 04, 05, 06. Night: 2-hour practice run (FAST=1).
- Tue 22 Dec: fix what broke, spec 07 (+ 08 if time). Code freeze by evening. Night: official run 22:00 → 06:00.
- Wed 23 Dec: commit runs/ logs and report, put real numbers in README and website, record video, submit by 20:00 IST.

## README must include before submitting
What the agents do and how to run them; the SonarQube Cloud project link; the official night's log in runs/; "Tools used: Tirion (all code), Claude (planning, specs, reviews), Framer (website design)"; a note that demo-shop's bugs were written on purpose and traffic was simulated, while the agents' work is real and unscripted.
