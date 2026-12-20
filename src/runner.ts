/**
 * Runs ledger items one at a time, each id queued once. After an incident ends with a PR it queues the
 * incident's siblings (the Sweeper). Before each sweep item it checks the night's budget: when it is used up the
 * item is left "waiting" for the next night.
 */
import type { Ledger, RunLog } from "./ledger/ledger.ts";
import { scrub } from "./safety/scrub.ts";

export interface RunnerDeps {
  readonly ledger: Ledger;
  readonly log: RunLog;
  readonly run: (id: string) => Promise<{ status: string; state: string }>;
  /** Queues the siblings of a passed incident; returns the new sweep item ids. */
  readonly sweep: (incidentId: string) => Promise<string[]>;
  /** False when the night's budget is used up (spec 06). */
  readonly budgetLeft: () => boolean | Promise<boolean>;
  readonly print?: (line: string) => void;
}

export class Runner {
  private readonly deps: RunnerDeps;
  private readonly queued = new Set<string>();
  private chain: Promise<void> = Promise.resolve();

  constructor(deps: RunnerDeps) {
    this.deps = deps;
  }

  enqueue(id: string): void {
    if (this.queued.has(id)) return;
    this.queued.add(id);
    this.print(`${id} queued`);
    this.chain = this.chain.then(() => this.process(id)).finally(() => this.queued.delete(id));
  }

  /** Resolves once every queued item (and the sweep items they queued) has been handled. */
  async idle(): Promise<void> {
    let seen: Promise<void> | undefined;
    while (seen !== this.chain) {
      seen = this.chain;
      await seen;
    }
  }

  private print(line: string): void {
    (this.deps.print ?? console.log)(`sedena: ${line}`);
  }

  private async process(id: string): Promise<void> {
    const { ledger, log } = this.deps;
    try {
      const item = await ledger.get(id);
      if (!item) return;
      if (item.kind === "sweep" && !(await this.deps.budgetLeft())) {
        await ledger.update(id, () => ({ state: "waiting" }));
        await log.append({ event: "sweep.waiting", id, reason: "the night's budget is used up" });
        this.print(`${id}: waiting for the next night (budget used up)`);
        return;
      }
      this.print(`${id}: workflow running`);
      const result = await this.deps.run(id);
      const after = await ledger.get(id);
      this.print(`${id}: workflow ${result.status}, state ${result.state}${after?.prUrl ? `, ${after.prUrl}` : ""}`);
      if (item.kind === "incident" && result.state === "pr_opened") {
        for (const sibling of await this.deps.sweep(id)) this.enqueue(sibling);
      }
    } catch (err) {
      const message = scrub((err as Error).stack ?? String(err));
      this.print(`${id}: workflow error: ${message}`);
      await log.append({ event: "workflow.error", id, error: message }).catch(() => undefined);
    }
  }
}
