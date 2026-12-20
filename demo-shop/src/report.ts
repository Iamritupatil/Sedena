import type { ErrorRequestHandler } from "express";
import { HttpError } from "./errors.ts";

export interface ErrorReport {
  service: "shop-api";
  level: "error";
  message: string;
  stack: string;
  url: string;
  count: 1;
}

/** Sends one report to `${SEDENA_INGEST_URL}/ingest`. Never rejects: Sedena being down must not hurt the shop. */
export async function reportToSedena(report: ErrorReport): Promise<void> {
  const ingestUrl = process.env.SEDENA_INGEST_URL;
  if (!ingestUrl) {
    return;
  }
  try {
    await fetch(`${ingestUrl.replace(/\/+$/, "")}/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(2000)
    });
  } catch (err) {
    console.warn(`[shop-api] could not report to Sedena: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Answers expected errors with their status; reports every unhandled one to Sedena and answers 500. */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const status = err instanceof HttpError ? err.status : Number(err?.status ?? err?.statusCode ?? 500);
  if (status >= 400 && status < 500) {
    res.status(status).json({ error: err.message });
    return;
  }
  const error = err instanceof Error ? err : new Error(String(err));
  console.error(`[shop-api] ${req.method} ${req.originalUrl} crashed: ${error.message}`);
  void reportToSedena({
    service: "shop-api",
    level: "error",
    message: error.message,
    stack: error.stack ?? "",
    url: req.originalUrl,
    count: 1
  });
  res.status(500).json({ error: "internal error" });
};
