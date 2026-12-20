// Plays shoppers against the demo shop for one 6-hour night, and fires each planted bug's
// trigger a few times a minute from its scheduled offset (A +30 min, B +2 h, C +3.5 h, D +5 h).
//   npm run traffic -- --base http://localhost:3000
//   FAST=1 squeezes the whole night into 15 minutes for practice runs.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NIGHT = 6 * HOUR;
const FAST = process.env.FAST === "1";
const SCALE = FAST ? (15 * MINUTE) / NIGHT : 1;
const SHOPPERS = 3;
const BUG_EVERY = 20_000; // about three triggers a minute per active bug
const SKUS = ["MUG-01", "TEE-02", "CAP-03", "STK-04", "NBK-05"];

interface Bug {
  name: string;
  at: number; // offset into the night, before FAST scaling
  what: string;
  trigger: () => Promise<number>;
}

const bugs: Bug[] = [
  {
    name: "A",
    at: 30 * MINUTE,
    what: "POST /cart/total with an empty cart",
    trigger: () => post("/cart/total", { items: [] })
  },
  {
    name: "B",
    at: 2 * HOUR,
    what: "POST /inventory/reserve with an unknown sku",
    trigger: () => post("/inventory/reserve", { items: [{ sku: "GHOST-404", qty: 1 }] })
  },
  {
    name: "C",
    at: 3.5 * HOUR,
    what: "POST /webhooks/payment with a cut-off JSON body",
    trigger: () => send("POST", "/webhooks/payment", '{"type":"payment.succeeded","data":{"orderId":')
  },
  {
    name: "D",
    at: 5 * HOUR,
    what: "POST /refunds for one line of a paid order",
    trigger: async () => post("/refunds", { orderId: await paidOrder([{ sku: "MUG-01", qty: 1 }, { sku: "NBK-05", qty: 2 }]), sku: "MUG-01" })
  }
];

const base = (argValue("--base") ?? "http://localhost:3000").replace(/\/+$/, "");
const start = Date.now();
const end = start + NIGHT * SCALE;
const shopperCounts: Record<string, number> = {};
const bugCounts: Record<string, Record<string, number>> = {};

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

function clock(ms: number): string {
  const s = Math.round(ms / 1000);
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function log(line: string): void {
  console.log(`[traffic +${clock(Date.now() - start)}] ${line}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(ms, end - Date.now()))));
}

function pick<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

function bump(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

async function send(method: string, path: string, body?: string): Promise<number> {
  const res = await fetch(base + path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(10_000)
  });
  await res.arrayBuffer();
  return res.status;
}

function post(path: string, body: unknown): Promise<number> {
  return send("POST", path, JSON.stringify(body));
}

function randomItems(): { sku: string; qty: number }[] {
  const skus = [...SKUS].sort(() => Math.random() - 0.5).slice(0, 1 + Math.floor(Math.random() * 3));
  return skus.map((sku) => ({ sku, qty: 1 + Math.floor(Math.random() * 3) }));
}

/** Checks out and pays an order, returning its id. */
async function paidOrder(items: { sku: string; qty: number }[]): Promise<string> {
  const res = await fetch(`${base}/checkout`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: `shopper${Math.floor(Math.random() * 1000)}@example.com`, items }),
    signal: AbortSignal.timeout(10_000)
  });
  if (res.status !== 201) {
    throw new Error(`checkout answered ${res.status}`);
  }
  const { id } = (await res.json()) as { id: string };
  const paid = await post("/webhooks/payment", { type: "payment.succeeded", data: { orderId: id } });
  if (paid !== 200) {
    throw new Error(`payment webhook answered ${paid}`);
  }
  return id;
}

const shopperActions: { name: string; run: () => Promise<number> }[] = [
  { name: "browse", run: () => send("GET", "/products") },
  { name: "cart", run: () => post("/cart/total", { items: randomItems() }) },
  { name: "order", run: async () => send("GET", `/orders/${await paidOrder(randomItems())}`) },
  { name: "refund", run: async () => post("/refunds", { orderId: await paidOrder(randomItems()) }) },
  { name: "reserve", run: () => post("/inventory/reserve", { items: [{ sku: pick(SKUS), qty: 1 }] }) }
];

async function shopper(): Promise<void> {
  while (Date.now() < end) {
    const action = pick(shopperActions);
    try {
      const status = await action.run();
      bump(shopperCounts, `${action.name} ${status}`);
      if (status >= 500) {
        log(`shopper ${action.name} got ${status} (not a scheduled bug)`);
      }
    } catch (err) {
      bump(shopperCounts, `${action.name} failed`);
      log(`shopper ${action.name} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    await sleep(500 + Math.random() * 2000);
  }
}

async function playBug(bug: Bug): Promise<void> {
  await sleep(bug.at * SCALE);
  if (Date.now() >= end) {
    return;
  }
  log(`bug ${bug.name} starts: ${bug.what}`);
  bugCounts[bug.name] = {};
  while (Date.now() < end) {
    try {
      const status = await bug.trigger();
      bump(bugCounts[bug.name], String(status));
      log(`bug ${bug.name} trigger answered ${status}`);
    } catch (err) {
      bump(bugCounts[bug.name], "failed");
      log(`bug ${bug.name} trigger failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    await sleep(BUG_EVERY * (0.75 + Math.random() * 0.5));
  }
}

function summary(): void {
  const shoppers = Object.entries(shopperCounts).map(([key, n]) => `${key}: ${n}`).join(", ") || "none yet";
  log(`shopper requests: ${shoppers}`);
  for (const [name, counts] of Object.entries(bugCounts)) {
    log(`bug ${name} triggers: ${Object.entries(counts).map(([status, n]) => `${status}: ${n}`).join(", ")}`);
  }
}

process.on("SIGINT", () => {
  log("stopped by hand");
  summary();
  process.exit(130);
});

log(`playing ${SHOPPERS} shoppers against ${base} for ${clock(end - start)}${FAST ? " (FAST=1)" : ""}`);
log(`schedule: ${bugs.map((bug) => `bug ${bug.name} at +${clock(bug.at * SCALE)}`).join(", ")}`);
const every = setInterval(summary, MINUTE);
await Promise.all([...Array.from({ length: SHOPPERS }, shopper), ...bugs.map(playBug)]);
clearInterval(every);
summary();
log("night over");
