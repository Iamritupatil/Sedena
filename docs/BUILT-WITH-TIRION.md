# Built with Tirion

Tirion was the main tool for building Sedena. This page lists the Tirion sessions saved on our PC and the commits made around the same time.

The list comes from `tirion sessions list --include-archived --json`, run in the project folder on 23 December. It shows 14 sessions. Two of them did no work (one was empty, one was a 4-second test), so the table has the other 12.

**In those 12 sessions Tirion made 1,518 tool calls over 51 turns. 100 of the calls ended in an error.**

| # | Started (UTC) | Last active (UTC) | Session title | Turns | Tool calls | Commits |
|---:|---|---|---|---:|---:|---|
| 1 | 19 Dec 13:57 | 19 Dec 18:33 | Build Astro marketing site in web/ | 15 | 236 | [a0eb888](https://github.com/Iamritupatil/Sedena/commit/a0eb888), [fcc3703](https://github.com/Iamritupatil/Sedena/commit/fcc3703), [fe5b0e9](https://github.com/Iamritupatil/Sedena/commit/fe5b0e9), [ef18dd0](https://github.com/Iamritupatil/Sedena/commit/ef18dd0), [1d97770](https://github.com/Iamritupatil/Sedena/commit/1d97770) |
| 2 | 19 Dec 18:45 | 20 Dec 05:15 | Read specs and build spec 00 | 2 | 89 | [e95faef](https://github.com/Iamritupatil/Sedena/commit/e95faef), [0e95875](https://github.com/Iamritupatil/Sedena/commit/0e95875) |
| 3 | 20 Dec 05:05 | 20 Dec 05:14 | Add AGENTS.md "Keep it lean" rules | 1 | 1 | [0e95875](https://github.com/Iamritupatil/Sedena/commit/0e95875) |
| 4 | 20 Dec 05:47 | 20 Dec 06:20 | Build spec 01 demo shop, verified | 4 | 55 | [b9a5b03](https://github.com/Iamritupatil/Sedena/commit/b9a5b03) |
| 5 | 20 Dec 06:20 | 20 Dec 17:14 | Build specs 02 through 04 | 5 | 277 | [15ada6d](https://github.com/Iamritupatil/Sedena/commit/15ada6d), [921ca9b](https://github.com/Iamritupatil/Sedena/commit/921ca9b) |
| 6 | 20 Dec 17:22 | 20 Dec 19:54 | Enable Sedena end to end run | 5 | 147 | [2a0b624](https://github.com/Iamritupatil/Sedena/commit/2a0b624), [d6fcc8c](https://github.com/Iamritupatil/Sedena/commit/d6fcc8c) |
| 7 | 21 Dec 04:57 | 21 Dec 12:08 | Redesign court report UI and tests | 7 | 150 | [5e373d4](https://github.com/Iamritupatil/Sedena/commit/5e373d4), [aa0b166](https://github.com/Iamritupatil/Sedena/commit/aa0b166), [9ad31d6](https://github.com/Iamritupatil/Sedena/commit/9ad31d6) |
| 8 | 21 Dec 06:36 | 21 Dec 06:40 | Serve courtroom assets and logo | 1 | 24 | [5e373d4](https://github.com/Iamritupatil/Sedena/commit/5e373d4) |
| 9 | 21 Dec 19:20 | 21 Dec 20:50 | Resolve SonarCloud issues in Sedena | 2 | 63 | [79dd469](https://github.com/Iamritupatil/Sedena/commit/79dd469), [00f8f7d](https://github.com/Iamritupatil/Sedena/commit/00f8f7d), [3f4d823](https://github.com/Iamritupatil/Sedena/commit/3f4d823) |
| 10 | 22 Dec 05:22 | 22 Dec 05:31 | Increase Iamritupatil_Sedena test coverage | 1 | 44 | [f2540b9](https://github.com/Iamritupatil/Sedena/commit/f2540b9) |
| 11 | 22 Dec 16:03 | 22 Dec 19:32 | Update Sedena status and tests | 7 | 310 | [86c9eea](https://github.com/Iamritupatil/Sedena/commit/86c9eea), [15cbb23](https://github.com/Iamritupatil/Sedena/commit/15cbb23), [706163c](https://github.com/Iamritupatil/Sedena/commit/706163c), [45c32e7](https://github.com/Iamritupatil/Sedena/commit/45c32e7), [5b725e8](https://github.com/Iamritupatil/Sedena/commit/5b725e8), [2b4e7bd](https://github.com/Iamritupatil/Sedena/commit/2b4e7bd), [c5eb2a9](https://github.com/Iamritupatil/Sedena/commit/c5eb2a9) |
| 12 | 23 Dec 05:51 | 23 Dec 06:13 | Add demo disclaimers and proof links | 1 | 122 | [2812e9b](https://github.com/Iamritupatil/Sedena/commit/2812e9b), [906c051](https://github.com/Iamritupatil/Sedena/commit/906c051) |

"Last active" is not working time. Some sessions stayed open for hours between turns.

## What the list doesn't show

- **Later changes on 23 December.** Pull requests [#26](https://github.com/Iamritupatil/Sedena/pull/26) to [#30](https://github.com/Iamritupatil/Sedena/pull/30) were also written with Tirion, on separate branches. Those sessions are not in this list.
- **The fixes Sedena makes on its own.** For those, Sedena starts Tirion by itself for each try at a fix. They are in the [run logs](../runs/).
- **What people did.** A person started every session, chose what to build, and reviewed and merged the pull requests. README edits and image uploads were made by hand.
- **What Claude did.** Claude helped with planning, specs, reviews and the README text. It is also the model Tirion used in the first sessions. Later sessions used Gemini.

## How to check it

- We matched sessions to commits by time and title. Open a commit to see its date and changes.
- The [demo video at 0:13](https://youtu.be/cnrorsCvdrI?t=13) shows part of this session list on our PC, with some of the same titles.
- The session list is stored on our PC, so you can't run that command and see our sessions.
