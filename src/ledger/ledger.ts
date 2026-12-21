/**
 * File-based ledger under runs/: one JSON record per incident or sweep item in runs/items/<id>.json, written
 * atomically (temp file, then rename), plus an append-only run log runs/night-YYYY-MM-DD.jsonl.
 */
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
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
  private readonly lastHashes = new Map<string, string>();
  private queue: Promise<void> = Promise.resolve();

  constructor(runsDir: string, now: () => Date = () => new Date()) {
    this.runsDir = resolveRootDir(runsDir);
    this.now = now;
  }

  fileFor(date: Date): string {
    return resolveWithin(this.runsDir, `night-${date.toISOString().slice(0, 10)}.jsonl`);
  }

  private async prevHashFor(file: string): Promise<string> {
    const cached = this.lastHashes.get(file);
    if (cached !== undefined) return cached;
    try {
      const safeFile = resolveWithin(this.runsDir, safeBasename(file.slice(this.runsDir.length + 1)));
      const raw = await readFile(safeFile, "utf8");
      const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const lastRaw = lines.at(-1);
      if (lastRaw) {
        const parsed = JSON.parse(lastRaw) as { hash?: unknown };
        if (typeof parsed.hash === "string") return parsed.hash;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    return GENESIS_HASH;
  }

  async append(event: RunLogEvent): Promise<void> {
    const run = this.queue.then(async () => {
      const at = this.now();
      const dir = resolveRootDir(this.runsDir);
      const file = resolveWithin(dir, `night-${at.toISOString().slice(0, 10)}.jsonl`);
      await mkdir(dir, { recursive: true });
      const prevHash = await this.prevHashFor(file);
      const scrubbed = scrubDeep({ at: at.toISOString(), ...event }) as Record<string, unknown>;
      const { hash: _ignoredHash, prevHash: _ignoredPrev, ...rest } = scrubbed;
      const entryWithoutHash = { ...rest, prevHash };
      const hash = computeLogEntryHash(entryWithoutHash);
      await appendFile(file, `${JSON.stringify({ ...entryWithoutHash, hash })}\n`);
      this.lastHashes.set(file, hash);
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
