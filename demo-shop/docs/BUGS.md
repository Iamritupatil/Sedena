# Planted bugs

These bugs were written on purpose so Sedena has something real to catch. This file is for humans; Sedena never reads it.

Each crash is caught by the error middleware (src/report.ts): the request gets a 500 and the error is posted to `${SEDENA_INGEST_URL}/ingest`. The shop keeps running.

Rule keys: fill in after spec 01b's first SonarQube analysis. The "expected" key is a guess until then; replace any bug SonarQube does not flag.

| Bug | Starts at | Endpoint | Triggering input | Planted at | Crash | Rule key |
| --- | --- | --- | --- | --- | --- | --- |
| A | +30 min | POST /cart/total | `{ "items": [] }` | src/routes/cart.ts:12, `lines.length < 0` is never true, so the empty-cart guard never fires | src/routes/cart.ts:16, `TypeError: Reduce of empty array with no initial value` | TBD (expected typescript:S3981) |
| B | +2 h | POST /inventory/reserve | `{ "items": [{ "sku": "GHOST-404", "qty": 1 }] }` | src/routes/inventory.ts:19, `new HttpError(404, ...)` is created but never thrown | src/routes/inventory.ts:21, `TypeError: Cannot read properties of undefined (reading 'stock')` | TBD (expected typescript:S3984) |
| C | +3.5 h | POST /webhooks/payment | a body that is not valid JSON, e.g. `{"type":"payment.succeeded","data":{"orderId":` | src/routes/webhooks.ts:12, an empty `catch` swallows the `JSON.parse` error | src/routes/webhooks.ts:14, `TypeError: Cannot read properties of undefined (reading 'data')` | TBD (expected typescript:S2486 or typescript:S108) |
| D | +5 h | POST /refunds | `{ "orderId": "<a paid order>", "sku": "<a sku in it>" }` (a partial refund) | src/routes/refunds.ts:32, `delete order.items[index]` leaves a hole in the array instead of removing the line | src/routes/refunds.ts:35, `TypeError: Cannot read properties of undefined (reading 'price')` | TBD (expected typescript:S2870) |

## Siblings (same pattern, other files)

| Bug | Sibling locations |
| --- | --- |
| A, `.length < 0` | src/routes/checkout.ts:15, src/routes/inventory.ts:13, src/routes/refunds.ts:18 |
| B, `new HttpError` without `throw` | src/routes/orders.ts:10, src/routes/refunds.ts:13, src/routes/webhooks.ts:16 |
| C, empty `catch` | src/routes/checkout.ts:21, src/routes/orders.ts:15, src/routes/refunds.ts:47 |
| D, `delete` on an array element | src/routes/cart.ts:10, src/routes/checkout.ts:13, src/routes/inventory.ts:11 |

## Traffic

`npm run traffic -- --base http://localhost:3000` plays shoppers with valid requests for a 6-hour night and fires each trigger above about three times a minute from its start time. `FAST=1` squeezes the night into 15 minutes (A at +1:15, B at +5:00, C at +8:45, D at +12:30).
