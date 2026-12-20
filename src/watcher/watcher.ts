/** The Watcher (Vigil): scrubs a report, fingerprints it, and opens one incident per new fingerprint. */
import type { Ledger, RunLog } from "../ledger/ledger.ts";
import { scrub } from "../safety/scrub.ts";
import { fingerprint } from "./fingerprint.ts";

export interface ErrorReport {
  readonly service: string;
  readonly level: string;
  readonly message: string;
  readonly stack: string;
  readonly url?: string;
  readonly count?: number;
}

export type WatchResult = { readonly kind: "opened"; readonly id: string } | { readonly kind: "repeat"; readonly id: string; readonly count: number };

export const incidentId = (hash: string) => `inc-${hash.slice(0, 12)}`;

export class Watcher {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly ledger: Ledger;
  private readonly log: RunLog;
  /** The app's folder: only frames from files inside it count toward the fingerprint. */
  private readonly appDir: string;
  private readonly onIncident: (id: string) => void;

  constructor(ledger: Ledger, log: RunLog, appDir: string, onIncident: (id: string) => void = () => {}) {
    this.ledger = ledger;
    this.log = log;
    this.appDir = appDir;
    this.onIncident = onIncident;
  }

  /** Handles one report. Reports are processed one at a time, so two copies of a new error open one incident. */
  handle(report: ErrorReport): Promise<WatchResult> {
    const result = this.queue.then(() => this.process(report));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async process(report: ErrorReport): Promise<WatchResult> {
    const message = scrub(report.message);
    const stack = scrub(report.stack);
    const url = report.url === undefined ? undefined : scrub(report.url);
    const fp = fingerprint(message, stack, this.appDir);
    const id = incidentId(fp.hash);
    const times = Math.max(1, Math.trunc(report.count ?? 1));

    const created = await this.ledger.create({
      id,
      kind: "incident",
      state: "open",
      fingerprint: fp.hash,
      count: times,
      error: { type: fp.type, message, stack, service: report.service, ...(url === undefined ? {} : { url }) },
      evidence: { fingerprint: { type: fp.type, normalizedMessage: fp.normalizedMessage, frames: fp.frames } }
    });
    if (created) {
      await this.log.append({ event: "incident.opened", id, type: fp.type, message, frames: fp.frames });
      this.onIncident(id);
      return { kind: "opened", id };
    }
    const item = await this.ledger.update(id, (i) => ({ count: (i.count ?? 0) + times }));
    await this.log.append({ event: "incident.repeat", id, count: item.count });
    return { kind: "repeat", id, count: item.count ?? 0 };
  }
}
