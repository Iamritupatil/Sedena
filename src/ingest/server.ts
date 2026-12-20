/** POST /ingest: validates the error report, hands it to the Watcher, and answers 202 at once. */
import { createServer, type Server } from "node:http";
import type { ErrorReport } from "../watcher/watcher.ts";

const MAX_BODY = 256 * 1024;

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

export function createIngestServer(handle: (report: ErrorReport) => Promise<unknown>, onError: (err: unknown) => void = () => {}): Server {
  return createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    };
    if (req.url?.split("?")[0] !== "/ingest") return reply(404, { error: "not found" });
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
