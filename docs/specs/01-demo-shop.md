# 01 · Demo shop (separate repo)

The shop is the app Sedena watches. It must be a SEPARATE repo with its own SonarQube project. Its planted bugs would fail Sedena's own quality gate if they lived in this repo.

## Before you start (the human does this)
- Create the GitHub repo `sedena-demo-shop`, clone it to E:\projects\sedena-demo-shop, and open a Tirion session there.
- Import it on sonarcloud.io (Automatic analysis) and set New Code to 30 days.

## Build (in sedena-demo-shop)
- Express + TypeScript + Vitest. Endpoints: GET /products, POST /cart/total, POST /checkout, GET /orders/:id, POST /refunds, POST /inventory/reserve, POST /webhooks/payment.
- A healthy test suite that passes, covering the happy paths only.
- An error middleware that POSTs each unhandled error to Sedena: `POST ${SEDENA_INGEST_URL}/ingest` with `{ service: "shop-api", level: "error", message, stack, url, count: 1 }`. It must never crash the shop if Sedena is down.

## Planted bugs
- 4 bugs, each a real code path that a real request triggers and that crashes or corrupts a result. Example kinds: a property read on a value that can be undefined; a promise that is never awaited or caught; an error swallowed by an empty catch; a wrong comparison. Pick only patterns SonarQube Cloud's TypeScript rules report.
- Each bug has 3–5 copies of the same pattern in other files, which become the Sweeper's siblings.
- After pushing, check sonarcloud.io: for each planted bug, write down the SonarQube rule key it raised. Keep only bugs SonarQube actually flags, and replace any it doesn't.
- docs/BUGS.md lists each bug: endpoint, triggering input, file:line, SonarQube rule key, and its sibling locations. This file is for the humans. Sedena never reads it.

## Traffic script
- scripts/traffic.ts plays shoppers: random valid requests all the time, plus each bug's triggering request starting at its scheduled offset (bug A at +30 min, B at +2 h, C at +3.5 h, D at +5 h), repeated a few times per minute.
- `FAST=1` compresses the whole schedule into 15 minutes for practice runs.
- `npm run traffic -- --base http://localhost:3000`

## Done when
The shop runs, its normal suite passes, each planted bug crashes on its trigger, sonarcloud.io flags each one under a known rule, and the traffic script follows the schedule.
