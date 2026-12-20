# 01 · Demo shop (inside this repo, in demo-shop/)

The shop is the app Sedena watches. It lives in demo-shop/ in this same repo, as its own npm project with its own package.json. Sedena's agents code at the repo root never imports from it.

## Build (in demo-shop/)
- Express + TypeScript + Vitest. Endpoints: GET /products, POST /cart/total, POST /checkout, GET /orders/:id, POST /refunds, POST /inventory/reserve, POST /webhooks/payment.
- A healthy test suite that passes, covering the happy paths only.
- An error middleware that POSTs each unhandled error to Sedena: `POST ${SEDENA_INGEST_URL}/ingest` with `{ service: "shop-api", level: "error", message, stack, url, count: 1 }`. It must never crash the shop if Sedena is down.

## Planted bugs
- 4 bugs, each a real code path that a real request triggers and that crashes or corrupts a result. Example kinds: a property read on a value that can be undefined; a promise that is never awaited or caught; an error swallowed by an empty catch; a wrong comparison. Pick only patterns SonarQube Cloud's TypeScript rules report.
- Each bug has 3–5 copies of the same pattern in other files (the Sweeper's siblings).
- demo-shop/docs/BUGS.md lists each bug: endpoint, triggering input, file:line, the SonarQube rule key (fill in after spec 01b's first analysis), and its sibling locations. This file is for humans; Sedena never reads it.

## Traffic script
- demo-shop/scripts/traffic.ts plays shoppers: random valid requests all the time, plus each bug's triggering request starting at its scheduled offset (bug A at +30 min, B at +2 h, C at +3.5 h, D at +5 h), repeated a few times per minute.
- `FAST=1` compresses the whole schedule into 15 minutes for practice runs.
- `npm run traffic -- --base http://localhost:3000`

## Done when
Inside demo-shop/: the shop runs, its normal suite passes, and each planted bug crashes on its trigger. The traffic script follows the schedule. Do not set up SonarQube here; spec 01b does that.
