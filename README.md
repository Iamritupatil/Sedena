 
<div align="center">

  <img src="SEDENA (1).svg" alt="Sedena" width="100%" />

  # 🌙 Sedena

  **Fixes tonight's bug, then every place with the same bug.**

  ![Night Shift](https://img.shields.io/badge/WeMakeDevs-Night%20Shift-111827)
  ![SonarCloud](https://img.shields.io/badge/SonarCloud-Quality%20Gate%20OK-brightgreen)
  ![Tests](https://img.shields.io/badge/Tests-146%2F146%20passing-brightgreen)
  ![License](https://img.shields.io/badge/License-MIT-blue)

  [Architecture](#-how-it-works) · [Proof](#-proof) · [Demo](#-demo) · [Quick Start](#-quick-start)

</div>

> SonarQube tells you what could break. Production tells you what did break. Sedena connects the two while you sleep.

## 🌙 The problem

Production bugs need investigation, reproduction, fixing, testing, and review. Even after fixing one incident, the same coding mistake might exist elsewhere.

**Sedena detects production errors, creates verified fixes, and hunts down sibling issues automatically.**

## ✨ What Sedena does

| 🔥 Respond | 🛡️ Prevent | 🌅 Report |
|---|---|---|
| Detects, deduplicates, investigates, and fixes production errors. | Finds other SonarQube issues caused by the same rule. | Generates an evidence-backed morning report. |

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
| **Watcher** | Scrubs sensitive data, fingerprints errors, drops duplicates. |
| **Investigator** | Omega agent diagnoses root cause and checks SonarQube. |
| **Fixer** | Tirion writes a reproducing test and minimal patch. |
| **Verifier** | Runs proof checks and anti-cheat validation. |
| **Sweeper** | Finds and fixes sibling issues of the same rule. |
| **Reporter** | Generates the morning report from execution evidence. |

## 🛡️ Proof

Every fix must pass four checks:

| Verification | Required result |
|---|---|
| Reproducing test before fix | FAIL |
| Same test after fix | PASS |
| Full test suite | PASS |
| SonarQube PR gate + original issue | PASS |

Anti-cheat checks reject skipped/deleted tests, weakened assertions, empty `catch` blocks, `NOSONAR`, and out-of-scope edits.

### Repository health — SonarCloud

<badge color="success">Quality Gate: OK</badge>

| Metric | Result |
|---|---:|
| Bugs | 0 |
| Vulnerabilities | 0 |
| Code smells | 0 |
| Duplicated lines | 0.0% |
| Security hotspots reviewed | 100% |

### Local Vitest v8 coverage

| Metric | Result |
|---|---:|
| Tests | 146 / 146 |
| Test files | 27 / 27 |
| Statements | 93.37% |
| Lines | 95.20% |
| Functions | 93.90% |
| Branches | 85.47% |

[View SonarCloud project](https://sonarcloud.io/project/overview?id=Iamritupatil_Sedena)

## 🌙 Six-hour unattended run

<badge color="success">6h 3m completed</badge>

| Metric | Result |
|---|---:|
| Clean requests | 42,348 |
| Raw HTTP 500s | 2,328 |
| Unique incidents | 4 |
| Deduplication | **99.8%** |
| Pull requests opened | 10 |
| Sibling issues fixed | 6 / 6 |
| Restarts | 1 |
| Unfinished items | 0 |
| Anti-cheat rejections | 0 |
| Spend | **$1.4005 / $3.00** |

PR SonarQube checks: **8 passed, 0 failed, 2 not checked.**

Traffic was simulated using `demo-shop/scripts/traffic.ts`, with deliberately planted bugs. Agent executions and fixes were unscripted.

Log integrity: `sedena verify-log` → **OK** (2,943 SHA-256 hashed lines).

## 🔌 Crash recovery

Sedena checkpoints completed work and resumes unfinished workflows after a restart.

```bash
./scripts/pull-the-plug.sh
```

This test deliberately kills the process with `kill -9`, restarts it, and checks that completed work is not repeated.

## 💸 Cost control

- No model inference while idle.
- Duplicate errors are counted, not reinvestigated.
- Uses smaller models for investigation and reporting.
- Tirion is invoked for code changes.
- Configurable night budget (`$3` default).

## 🚀 Quick start

```bash
git clone https://github.com/iamritupatil/sedena.git
cd sedena
npm install
cp .env.example .env
npm start
```

Configure GitHub, SonarCloud, Omega, and Tirion credentials in `.env`.

Open the Court UI:

`http://localhost:8787/`

Demo:

```bash
./scripts/judge-demo.sh
```

## 🧰 Built with

- **Tirion** — code generation and fixes
- **Omega** — agent orchestration and checkpoints
- **SonarQube Cloud** — static analysis and quality gates
- **Node.js · Express · TypeScript · Vitest**

## 🛡️ Safety

- Sensitive data is scrubbed before model processing.
- Fixes happen in isolated Git worktrees.
- Every code change becomes a pull request.
- Nothing is pushed directly to `main`.
- Human approval is required before merging.

## 🎬 Demo

**Video:** [Watch Sedena](<VIDEO_URL>)

## 📜 License

MIT

---

<div align="center">

  **Built for WeMakeDevs Night Shift Hackathon 2026**

  Sponsored by Sonar and Future AGI.

  *Fix the fire. Then fix every place it could happen again.* 🌙

</div>
