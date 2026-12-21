/** POST /ingest: validates the error report, hands it to the Watcher, and answers 202 at once. Also serves the court UI when configured. */
import { createReadStream, type Stats } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  handleApproveVerified,
  handleCustomOrder,
  handleFixAll,
  handleLeaveWaiting,
  isLocalhostRequest,
  type ActionResponse,
  type CourtActionDeps
} from "../report/court-actions.ts";
import { collectCourtStatus, COURT_CSS, renderCourtroomHtml, renderEdictHtml } from "../report/court.ts";
import type { ErrorReport } from "../watcher/watcher.ts";

export interface CourtOptions extends CourtActionDeps {
  readonly budgetUsd?: number;
  readonly courtAssetsDir?: string;
}

const MAX_BODY = 256 * 1024;
const DEFAULT_COURT_ASSETS_DIR = fileURLToPath(new URL("../../assets/court", import.meta.url));
const SEDENA_MARK_PATH = fileURLToPath(new URL("../../web/public/sedena-mark.png", import.meta.url));
const SAFE_COURT_ASSET_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(mp4|png|webp|svg)$/i;
const COURT_ASSET_MIME: Readonly<Record<string, string>> = {
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml"
};

type ParsedRange =
  | { readonly kind: "none" }
  | { readonly kind: "invalid" }
  | { readonly kind: "bytes"; readonly start: number; readonly end: number };

function parseByteRange(header: string | undefined, size: number): ParsedRange {
  if (!header) return { kind: "none" };
  const trimmed = header.trim();
  if (!trimmed.startsWith("bytes=")) return { kind: "none" };
  if (size <= 0) return { kind: "invalid" };
  const match = /^bytes=(\d*)-(\d*)$/.exec(trimmed);
  if (!match) return { kind: "invalid" };
  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (startRaw === "" && endRaw === "") return { kind: "invalid" };

  let start: number;
  let end: number;
  if (startRaw === "") {
    const suffix = Number(endRaw);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "invalid" };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else if (endRaw === "") {
    start = Number(startRaw);
    end = size - 1;
  } else {
    start = Number(startRaw);
    end = Math.min(Number(endRaw), size - 1);
  }

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || start > end) {
    return { kind: "invalid" };
  }
  return { kind: "bytes", start, end };
}

function parseCourtAssetName(rawPath: string): { readonly ok: true; readonly name: string; readonly contentType: string } | { readonly ok: false } {
  const rawName = rawPath.slice("/court-assets/".length);
  if (!rawName || rawName.includes("/") || rawName.includes("\\") || rawName.includes("..")) {
    return { ok: false };
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawName);
  } catch {
    return { ok: false };
  }
  if (decoded.includes("/") || decoded.includes("\\") || decoded.includes("..") || !SAFE_COURT_ASSET_RE.test(decoded)) {
    return { ok: false };
  }
  const contentType = COURT_ASSET_MIME[extname(decoded).toLowerCase()];
  if (!contentType) return { ok: false };
  return { ok: true, name: decoded, contentType };
}

function streamFile(
  res: ServerResponse,
  filePath: string,
  range: { readonly start: number; readonly end: number } | undefined,
  onError: (err: unknown) => void
): void {
  const stream = createReadStream(filePath, range);
  stream.on("error", (err) => {
    onError(err);
    if (!res.headersSent) {
      res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "failed to read asset" }));
    } else {
      res.destroy();
    }
  });
  res.on("close", () => {
    if (!res.writableEnded) stream.destroy();
  });
  stream.pipe(res);
}

async function serveStaticFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  contentType: string,
  onError: (err: unknown) => void
): Promise<void> {
  let stats: Stats;
  try {
    stats = await stat(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "asset not found" }));
      return;
    }
    throw err;
  }
  if (!stats.isFile()) {
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "asset not found" }));
    return;
  }

  const size = stats.size;
  const parsedRange = parseByteRange(req.headers.range, size);
  if (parsedRange.kind === "invalid") {
    res.writeHead(416, { "content-range": `bytes */${size}` }).end();
    return;
  }

  const baseHeaders: Record<string, string> = {
    "content-type": contentType,
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=3600",
    "x-content-type-options": "nosniff"
  };

  if (parsedRange.kind === "bytes") {
    const { start, end } = parsedRange;
    res.writeHead(206, {
      ...baseHeaders,
      "content-length": String(end - start + 1),
      "content-range": `bytes ${start}-${end}/${size}`
    });
    streamFile(res, filePath, { start, end }, onError);
    return;
  }

  res.writeHead(200, { ...baseHeaders, "content-length": String(size) });
  streamFile(res, filePath, undefined, onError);
}

async function serveCourtAsset(
  req: IncomingMessage,
  res: ServerResponse,
  assetsDir: string,
  name: string,
  contentType: string,
  onError: (err: unknown) => void
): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(assetsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "asset not found" }));
      return;
    }
    throw err;
  }
  const matched = entries.find((entry) => entry === name);
  if (!matched) {
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "asset not found" }));
    return;
  }
  await serveStaticFile(req, res, join(assetsDir, matched), contentType, onError);
}

/** Returns the report, or a list of what is wrong with the payload. */
export function validateReport(body: unknown): { ok: true; report: ErrorReport } | { ok: false; problems: string[] } {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { ok: false, problems: ["body must be a JSON object"] };
  const b = body as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of ["service", "level", "message", "stack"] as const) {
    if (typeof b[key] !== "string" || (key !== "stack" && b[key] === "")) problems.push(`${key} must be a non-empty string`);
  }
  if (b["url"] !== undefined && typeof b["url"] !== "string") problems.push("url must be a string");
  if (b["count"] !== undefined && !(Number.isInteger(b["count"]) && (b["count"] as number) > 0)) problems.push("count must be a positive integer");
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    report: {
      service: b["service"] as string,
      level: b["level"] as string,
      message: b["message"] as string,
      stack: b["stack"] as string,
      ...(typeof b["url"] === "string" ? { url: b["url"] } : {}),
      ...(typeof b["count"] === "number" ? { count: b["count"] } : {})
    }
  };
}

function readJsonBody(
  req: IncomingMessage,
  options: { readonly allowEmpty: boolean }
): Promise<{ readonly ok: true; readonly value: Record<string, unknown> } | { readonly ok: false; readonly status: number; readonly error: string }> {
  return new Promise((resolvePromise) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) tooBig = true;
      else chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooBig) {
        resolvePromise({ ok: false, status: 413, error: `body over ${MAX_BODY} bytes` });
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        if (options.allowEmpty) resolvePromise({ ok: true, value: {} });
        else resolvePromise({ ok: false, status: 400, error: "body must be a JSON object" });
        return;
      }
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          resolvePromise({ ok: false, status: 400, error: "body must be a JSON object" });
          return;
        }
        resolvePromise({ ok: true, value: parsed as Record<string, unknown> });
      } catch {
        resolvePromise({ ok: false, status: 400, error: "body is not valid JSON" });
      }
    });
  });
}

async function handleCourtPost(
  path: string,
  req: IncomingMessage,
  res: ServerResponse,
  court: CourtOptions,
  onError: (err: unknown) => void
): Promise<void> {
  const replyJson = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
  };
  if (!isLocalhostRequest(req)) {
    replyJson(403, { ok: false, error: "court actions are localhost-only" });
    return;
  }
  if (req.method !== "POST") {
    replyJson(405, { ok: false, error: "use POST" });
    return;
  }
  const parsed = await readJsonBody(req, { allowEmpty: path !== "/api/court/order" });
  if (!parsed.ok) {
    replyJson(parsed.status, { ok: false, error: parsed.error });
    return;
  }
  try {
    let result: ActionResponse;
    if (path === "/api/court/fix-all") {
      result = await handleFixAll(court);
    } else if (path === "/api/court/approve-verified") {
      result = await handleApproveVerified(court, parsed.value as { readonly recheckGate?: boolean; readonly itemIds?: readonly string[] });
    } else if (path === "/api/court/leave") {
      result = await handleLeaveWaiting(court, parsed.value as { readonly itemIds?: readonly string[] });
    } else if (path === "/api/court/order") {
      result = await handleCustomOrder(court, parsed.value as { readonly order?: unknown });
    } else {
      replyJson(404, { ok: false, error: "not found" });
      return;
    }
    replyJson(result.status, result.body);
  } catch (err) {
    onError(err);
    replyJson(500, { ok: false, error: "court action failed" });
  }
}

export function createIngestServer(
  handle: (report: ErrorReport) => Promise<unknown>,
  onError: (err: unknown) => void = () => {},
  court?: CourtOptions
): Server {
  return createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    };
    const replyText = (status: number, contentType: string, body: string) => {
      res.writeHead(status, { "content-type": contentType, "cache-control": "no-store" }).end(body);
    };
    const rawPath = (req.url ?? "/").split("?")[0] ?? "/";
    const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = parsed.pathname;

    if (court && req.method === "GET") {
      if (rawPath.startsWith("/court-assets/")) {
        const asset = parseCourtAssetName(rawPath);
        if (!asset.ok) return reply(400, { error: "invalid court asset path" });
        const assetsDir = court.courtAssetsDir ?? DEFAULT_COURT_ASSETS_DIR;
        void serveCourtAsset(req, res, assetsDir, asset.name, asset.contentType, onError).catch((err) => {
          onError(err);
          if (!res.headersSent) reply(500, { error: "failed to read court asset" });
        });
        return;
      }
      if (path === "/court") return replyText(200, "text/html; charset=utf-8", renderCourtroomHtml());
      if (path === "/court.css") return replyText(200, "text/css; charset=utf-8", COURT_CSS);
      if (path === "/sedena-mark.png") {
        void serveStaticFile(req, res, SEDENA_MARK_PATH, "image/png", onError).catch((err) => {
          onError(err);
          if (!res.headersSent) reply(500, { error: "failed to read brand mark" });
        });
        return;
      }
      if (path === "/api/status") {
        void collectCourtStatus(court.runsDir, court.budgetUsd)
          .then((status) => replyText(200, "application/json; charset=utf-8", JSON.stringify(status)))
          .catch((err) => {
            onError(err);
            reply(500, { error: "failed to read court status" });
          });
        return;
      }
      if (path === "/" || path === "/report") {
        const date = parsed.searchParams.get("date") ?? undefined;
        void renderEdictHtml(court.runsDir, { ...(court.budgetUsd !== undefined ? { budgetUsd: court.budgetUsd } : {}), ...(date ? { date } : {}) })
          .then((html) => replyText(200, "text/html; charset=utf-8", html))
          .catch((err) => {
            onError(err);
            reply(500, { error: "failed to render report" });
          });
        return;
      }
    }

    if (court && path.startsWith("/api/court/")) {
      void handleCourtPost(path, req, res, court, onError);
      return;
    }

    if (path !== "/ingest") return reply(404, { error: "not found" });
    if (req.method !== "POST") return reply(405, { error: "use POST" });

    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) tooBig = true;
      else chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooBig) return reply(413, { error: `body over ${MAX_BODY} bytes` });
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reply(400, { error: "body is not valid JSON" });
      }
      const checked = validateReport(body);
      if (!checked.ok) return reply(400, { error: checked.problems.join("; ") });
      reply(202, { accepted: true });
      handle(checked.report).catch(onError);
    });
  });
}
