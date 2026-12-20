import { createApp } from "./app.ts";

const port = Number(process.env.PORT ?? 3000);
const ingest = process.env.SEDENA_INGEST_URL;

createApp().listen(port, () => {
  console.log(`[shop-api] listening on http://localhost:${port}`);
  console.log(`[shop-api] ${ingest ? `reporting crashes to ${ingest}/ingest` : "SEDENA_INGEST_URL not set: crashes are not reported"}`);
});
