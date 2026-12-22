 <div align="center">

<img src="SEDENA (1).svg"  width="100%" />

# 🌙 Sedena

**Fixes tonight's bug, then every place with the same bug.**

[![Night Shift](https://img.shields.io/badge/WeMakeDevs-Night%20Shift-111827)](https://www.wemakedevs.org/)
[![SonarCloud](https://img.shields.io/badge/SonarCloud-Quality%20Gate%20OK-brightgreen)](https://sonarcloud.io/project/overview?id=Iamritupatil_Sedena)
[![Tests](https://img.shields.io/badge/Tests-146%2F146%20passing-brightgreen)](#-proof)
[![License](https://img.shields.io/badge/License-MIT-blue)](LICENSE)

[Architecture](#-how-it-works) · [Proof](#-proof) · [Six-hour run](#-the-six-hour-run) · [Quick start](#-quick-start)

</div>

> SonarQube tells you what could break. Production tells you what did break. Sedena connects the two while you sleep.

## 🌙 The problem

A production bug is rarely just one bug.

Teams must investigate errors, reproduce failures, write fixes, run tests, and review changes. Meanwhile, the same coding mistake may exist elsewhere in the codebase.

**Sedena turns production errors into verified pull requests — then hunts down the same underlying issue across the repository.**

## ✨ What Sedena does

| 🔥 Respond | 🛡️ Prevent | 🌅 Report |
|---|---|---|
| Detects, deduplicates, investigates, and fixes production errors. | Finds sibling SonarQube issues and creates separate fix PRs. | Generates an evidence-backed morning report. |

## 🧭 How it works

```mermaid
flowchart LR
    A["Demo Shop"] --> B["Watcher"]
    B --> C["Investigator · Omega"]
    C --> D["Fixer · Tirion"]
    D --> E["Verifier"]
    E --> F["Pull Request"]
    E --> G["Sweeper · SonarQube"]
    G --> D
    F --> H["Reporter · Omega"]
    H --> I["Acta Diurna"]
```

| Component | Responsibility |
|---|---|
| **Watcher** | Plain code. Scrubs sensitive data, fingerprints errors, and drops duplicates. |
| **Investigator** | Omega agent diagnoses root causes and checks SonarQube rules. |
| **Fixer** | Tirion writes a reproducing test and minimal patch in an isolated Git worktree. |
| **Verifier** | Runs four proof checks and anti-cheat validation. |
| **Sweeper** | Finds sibling issues of the same SonarQube rule and queues separate fixes. |
| **Reporter** | Omega generates the morning report from recorded evidence. |

## 🛡️ Proof

A generated patch is not automatically a successful fix.

Every fix must pass:

| Verification | Expected result |
|---|---|
| Reproducing test before fix | FAIL |
| Same test after fix | PASS |
| Full test suite | PASS |
| PR SonarQube gate + original issue | PASS |

Anti-cheat checks reject skipped or deleted tests, weakened assertions, empty `catch` blocks, `NOSONAR`, and out-of-scope edits.

### SonarCloud — `Iamritupatil_Sedena`

<badge color="success">Quality Gate: OK</badge>

| Metric | Result |
|---|---:|
| Bugs | 0 |
| Vulnerabilities | 0 |
| Code smells | 0 |
| Duplicated lines | 0.0% |
| Security hotspots reviewed | 100% |

[View SonarCloud project](https://sonarcloud.io/project/overview?id=Iamritupatil_Sedena)

### Local Vitest v8 coverage — `f2540b9`

| Metric | Result |
|---|---:|
| Tests | 146 / 146 |
| Test files | 27 / 27 |
| Statements | 93.37% |
| Lines | 95.20% |
| Functions | 93.90% |
| Branches | 85.47% |

*Coverage is from the local Vitest v8 run, not a SonarCloud coverage claim.*

## 🌙 The six-hour run

<badge color="success">6h 3m unattended</badge>

Recorded on December 21, 2026.

| Metric | Result |
|---|---:|
| Requests processed | 42,348 |
| Raw HTTP 500s | 2,328 |
| Unique incidents | 4 |
| Deduplication | **99.8%** |
| Pull requests | 10 (#7–#16) |
| Sibling issues fixed | 6 / 6 |
| PR SonarQube checks | 8 passed · 0 failed · 2 unchecked |
| Restarts | 1 |
| Unfinished items | 0 |
| Anti-cheat rejections | 0 |
| SHA-256 hashed log lines | 2,943 |
| Recorded spend | **$1.4005 / $3.00** |

Log verification: `sedena verify-log` → **OK**.

**Honest demo disclosure:** Sedena monitored `demo-shop/`, an Express + TypeScript application. Traffic was simulated using `demo-shop/scripts/traffic.ts`, and bugs were deliberately planted. Agent investigations and fixes were unscripted. The two unchecked PR gates are reported as unchecked, not passed.

## 🔌 Crash recovery

Sedena checkpoints completed work and resumes unfinished workflows after a crash.

```bash
./scripts/pull-the-plug.sh
```

The test deliberately terminates the process using `kill -9`, restarts it, and checks that completed work is not repeated.

## 💸 Cost control

- No model inference while idle.
- Duplicate errors are counted, not reinvestigated.
- Smaller models handle investigation and reporting.
- Tirion is used for code changes.
- Configurable spending cap (`$3` default).

## 🚀 Quick start

**Requirements:** Node.js `>=22.18.0`, Git, and configured GitHub, SonarCloud, Omega, and Tirion credentials.

```bash
git clone https://github.com/iamritupatil/sedena.git
cd sedena
npm install
cp .env.example .env
npm start
```

Configure your credentials in `.env`.

**Court UI — Acta Diurna**

- `http://localhost:8787/`
- `http://localhost:8787/report`

Run the demo:

```bash
./scripts/judge-demo.sh
```

## 🧰 Built with

| Technology | Purpose |
|---|---|
| **Tirion** | Main coding tool |
| **Omega** | Agent orchestration and checkpoints |
| **SonarQube Cloud** | Static analysis and quality gates |
| Node.js · Express · TypeScript | Runtime and application |
| Vitest | Testing and coverage |
| Claude | Planning, architecture, initial README draft |
| Framer | Website design |

## 🔐 Safety

- Sensitive data is scrubbed before model processing.
- Fixes run in isolated Git worktrees.
- Every code change becomes a pull request.
- Nothing is pushed directly to `main`.
- Human approval is required before merging.
- Secrets and private checkpoints must remain out of version control.

## 🎬 Demo

**Video:** [Watch Sedena](<VIDEO_URL>)

## 📜 License

MIT — see [LICENSE](LICENSE).

---

<div align="center">

**Built for WeMakeDevs Night Shift Hackathon · December 2026**

Sponsored by **Sonar** and **Future AGI**.

*Fix the fire. Then fix every place it could happen again.* 🌙

</div>
