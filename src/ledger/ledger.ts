/**
 * File-based ledger under runs/: one JSON record per incident or sweep item in runs/items/<id>.json, written
 * atomically (temp file, then rename), plus an append-only run log runs/night-YYYY-MM-DD.jsonl.
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { resolveRootDir, resolveWithin, safeBasename } from "../safety/paths.ts";
import { scrubDeep } from "../safety/scrub.ts";

export type ItemKind = "incident" | "sweep";

export interface ItemRecord {
  readonly id: string;
  readonly kind: ItemKind;
  readonly state: string;
  readonly stepsDone: readonly string[];
  /** Step name -> what that step found or did. */
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Incident fields. */
  readonly fingerprint?: string;
  readonly count?: number;
  readonly error?: { readonly type: string; readonly message: string; readonly stack: string; readonly url?: string; readonly service: string };
  readonly prUrl?: string;
  readonly costUsd?: number;
  /** Sweep items: the incident they come from and the SonarQube issue they fix. */
  readonly parentId?: string;
  readonly issueKey?: string;
  /** Every rejection of a fix attempt, with its reasons (the morning report shows them). */
  readonly rejections?: ReadonlyArray<{ readonly step: string; readonly reasons: readonly string[]; readonly at: string }>;
}

export class Ledger {
  readonly runsDir: string;
  private readonly now: () => Date;
  /** Serializes read-modify-write per item, so concurrent updates never lose one. */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(runsDir: string, now: () => Date = () => new Date()) {
    this.runsDir = resolveRootDir(runsDir);
    this.now = now;
  }

  get itemsDir(): string {
    return resolveWithin(this.runsDir, "items");
  }

  private itemFile(id: string): string {
    if (!/^[\w.-]+$/.test(id) || id === "." || id === "..") throw new Error(`invalid item id: ${id}`);
    return resolveWithin(this.itemsDir, `${safeBasename(id)}.json`);
  }

  async get(id: string): Promise<ItemRecord | undefined> {
    try {
      return JSON.parse(await readFile(this.itemFile(id), "utf8")) as ItemRecord;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
  }

  async list(): Promise<ItemRecord[]> {
    let names: string[];
    try {
      names = await readdir(this.itemsDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const items = await Promise.all(names.filter((n) => n.endsWith(".json")).map((n) => this.get(n.slice(0, -".json".length))));
    return items.filter((i): i is ItemRecord => i !== undefined).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Creates the item. Returns false (and changes nothing) when it already exists. */
  async create(item: Omit<ItemRecord, "createdAt" | "updatedAt" | "stepsDone" | "evidence"> & Partial<Pick<ItemRecord, "stepsDone" | "evidence">>): Promise<boolean> {
    return this.locked(item.id, async () => {
      if (await this.get(item.id)) return false;
      const at = this.now().toISOString();
      await this.write({ stepsDone: [], evidence: {}, ...item, createdAt: at, updatedAt: at });
      return true;
    });
  }

  /** Applies `change` to the stored item and saves the result atomically. */
  async update(id: string, change: (item: ItemRecord) => Partial<ItemRecord>): Promise<ItemRecord> {
    return this.locked(id, async () => {
      const item = await this.get(id);
      if (!item) throw new Error(`no ledger item ${id}`);
      const next: ItemRecord = { ...item, ...change(item), id: item.id, createdAt: item.createdAt, updatedAt: this.now().toISOString() };
      await this.write(next);
      return next;
    });
  }

  /** Records a finished step: its evidence, the new state, and the step in stepsDone (once). */
  async stepDone(id: string, step: string, evidence: unknown, state: string): Promise<ItemRecord> {
    return this.update(id, (item) => ({
      state,
      stepsDone: item.stepsDone.includes(step) ? item.stepsDone : [...item.stepsDone, step],
      evidence: { ...item.evidence, [step]: scrubDeep(evidence) }
    }));
  }

  private async write(item: ItemRecord): Promise<void> {
    const dir = this.itemsDir;
    await mkdir(dir, { recursive: true });
    const file = this.itemFile(item.id);
    const tmp = resolveWithin(dir, `${safeBasename(item.id)}.json.${process.pid}.${Date.now()}.tmp`);
    await writeFile(tmp, `${JSON.stringify(item, null, 2)}\n`);
    await rename(tmp, file);
  }

  private async locked<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const run = previous.then(work, work);
    const settled = run.catch(() => undefined);
    this.locks.set(id, settled);
    try {
      return await run;
    } finally {
      if (this.locks.get(id) === settled) this.locks.delete(id);
    }
  }
}

export interface RunLogEvent {
  readonly event: string;
  readonly [key: string]: unknown;
}

export const GENESIS_HASH = "0".repeat(64);
const LOCK_STALE_MS = 10_000;
const LOCK_POLL_MS = 15;
const LOCK_WAIT_TIMEOUT_MS = 30_000;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort((a, b) => a.localeCompare(b));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function computeLogEntryHash(entryWithoutHash: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson(entryWithoutHash)).digest("hex");
}

/** Append-only run log: one scrubbed, hash-chained JSON line per event in runs/night-YYYY-MM-DD.jsonl (UTC date). */
export class RunLog {
  readonly runsDir: string;
  private readonly now: () => Date;
  private readonly lastStates = new Map<string, { hash: string; size: number; mtimeMs: number }>();
  private queue: Promise<void> = Promise.resolve();

  constructor(runsDir: string, now: () => Date = () => new Date()) {
    this.runsDir = resolveRootDir(runsDir);
    this.now = now;
  }

  fileFor(date: Date): string {
    return resolveWithin(this.runsDir, `night-${date.toISOString().slice(0, 10)}.jsonl`);
  }

  private async prevHashFor(file: string, fileName: string): Promise<string> {
    const safeFile = resolveWithin(this.runsDir, safeBasename(fileName));
    let st;
    try {
      st = await stat(safeFile);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return GENESIS_HASH;
      throw err;
    }
    const cached = this.lastStates.get(file);
    if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
      return cached.hash;
    }
    const raw = await readFile(safeFile, "utf8");
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const lastRaw = lines.at(-1);
    if (lastRaw) {
      const parsed = JSON.parse(lastRaw) as { hash?: unknown };
      if (typeof parsed.hash === "string") return parsed.hash;
    }
    return GENESIS_HASH;
  }

  private async withFileLock(dir: string, fileName: string, work: () => Promise<void>): Promise<void> {
    const lockFile = resolveWithin(dir, `${safeBasename(fileName)}.lock`);
    const token = `${process.pid}:${randomUUID()}\n`;
    const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
    for (;;) {
      try {
        const handle = await open(lockFile, "wx");
        try {
          await handle.writeFile(token, "utf8");
        } finally {
          await handle.close();
        }
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "EEXIST" && code !== "EPERM") throw err;
        try {
          const st = await stat(lockFile);
          if (Date.now() - st.mtimeMs >= LOCK_STALE_MS) {
            const stale = resolveWithin(dir, `${safeBasename(fileName)}.stale.${process.pid}.${randomUUID()}`);
            try {
              await rename(lockFile, stale);
              await rm(stale, { force: true });
              continue;
            } catch (renameErr) {
              if ((renameErr as NodeJS.ErrnoException).code === "ENOENT") continue;
            }
          }
        } catch (statErr) {
          if ((statErr as NodeJS.ErrnoException).code === "ENOENT") {
            if (code === "EPERM") throw err;
            continue;
          }
        }
        if (Date.now() >= deadline) {
          throw new Error(`timed out waiting for RunLog lock ${lockFile}`);
        }
        await delay(LOCK_POLL_MS);
      }
    }
    try {
      await work();
    } finally {
      const current = await readFile(lockFile, "utf8").catch(() => undefined);
      if (current === undefined || current === token) {
        await rm(lockFile, { force: true }).catch(() => undefined);
      }
    }
  }

  async append(event: RunLogEvent): Promise<void> {
    const run = this.queue.then(async () => {
      const at = this.now();
      const dir = resolveRootDir(this.runsDir);
      const fileName = `night-${at.toISOString().slice(0, 10)}.jsonl`;
      const file = resolveWithin(dir, fileName);
      await mkdir(dir, { recursive: true });
      await this.withFileLock(dir, fileName, async () => {
        const prevHash = await this.prevHashFor(file, fileName);
        const scrubbed = scrubDeep({ at: at.toISOString(), ...event }) as Record<string, unknown>;
        const { hash: _ignoredHash, prevHash: _ignoredPrev, ...rest } = scrubbed;
        const entryWithoutHash = { ...rest, prevHash };
        const hash = computeLogEntryHash(entryWithoutHash);
        await appendFile(file, `${JSON.stringify({ ...entryWithoutHash, hash })}\n`);
        const after = await stat(file);
        this.lastStates.set(file, { hash, size: after.size, mtimeMs: after.mtimeMs });
      });
    });
    this.queue = run.catch(() => undefined);
    await run;
  }

  /** Writes a heartbeat line now and every `intervalMs` (default 60 s). Returns a function that stops it. */
  startHeartbeat(intervalMs = 60_000): () => void {
    const beat = () => void this.append({ event: "heartbeat", pid: process.pid }).catch(() => undefined);
    beat();
    const timer = setInterval(beat, intervalMs);
    return () => clearInterval(timer);
  }
}
