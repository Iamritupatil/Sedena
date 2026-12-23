# Sedena build specs

Build these in order. Each one must work, with tests passing, before the next starts.

| # | Spec | Result |
| --- | --- | --- |
| 00 | spike.md | Proof that an Omega workflow survives kill -9, and that Tirion runs headless |
| 01 | demo-shop.md | The demo-shop/ folder in this repo: a small shop API with planted bugs SonarQube flags, plus a traffic script |
| 02 | core-loop.md | One crash in the shop becomes one checked pull request |
| 03 | verifier.md | All four checks plus the anti-cheat scan, one retry, "left for you" |
| 04 | sweeper.md | Same SonarQube rule, every other place, one item each |
| 05 | resume.md | Pull the plug mid-sweep, restart, nothing repeated |
| 06 | reporter.md | 07:00 report from the ledger, Telegram, cost meter and budget cap |
| 07 | night.md | Start, status and practice scripts for the 6-hour run |

Rules that apply to every spec:
- Node.js 22, TypeScript (strict), Vitest. Agents code lives at the repo root (src/, test/, scripts/); the website in web/ is separate.
- Unit tests never call the network: SonarQube, GitHub, Telegram, Omega models and Tirion are behind small interfaces with fakes in tests.
- Secrets only from environment variables (see .env.example), never committed, never logged.
- Personal data is masked before it reaches a model, a pull request, a log line or a message.
- Never fake results. A check that did not run is recorded as "not_checked", never as passed.
- Every PowerShell script gets a .sh twin, and every script prints what it did.
