/**
 * Schedules the morning report at 07:00 local time using Omega's durable task schedule planner
 * (`planOmegaDurableTaskSchedule` and `runDueOmegaDurableTaskSchedules`), checking once per minute so
 * `sedena start` fires the report at 07:00 and records the run epoch idempotently.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { omegaDurableTaskScheduleRunKey, planOmegaDurableTaskSchedule, runDueOmegaDurableTaskSchedules } from "@future-agi/omega-core";

export interface ScheduleState {
  readonly lastRunAt?: string;
  readonly lastRunKey?: string;
}

const scheduleFile = (runsDir: string) => join(runsDir, "report-schedule.json");

/** Next occurrence of `hour:minute` local time strictly at or after `from` (or today's if in the future). */
export function nextDailySlot(from: Date, hour = 7, minute = 0): Date {
  const slot = new Date(from.getFullYear(), from.getMonth(), from.getDate(), hour, minute, 0, 0);
  if (slot.getTime() <= from.getTime()) slot.setDate(slot.getDate() + 1);
  return slot;
}

export function localDateString(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function readSchedule(runsDir: string): Promise<ScheduleState> {
  try {
    return JSON.parse(await readFile(scheduleFile(runsDir), "utf8")) as ScheduleState;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

async function writeSchedule(runsDir: string, state: ScheduleState): Promise<void> {
  await mkdir(runsDir, { recursive: true });
  const file = scheduleFile(runsDir);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`);
  await rename(tmp, file);
}

/**
 * Runs Omega's schedule check for the 07:00 local-time morning report. When `now >= nextTarget`, forces or
 * evaluates the Omega daily schedule (`sedena-morning-report`) and runs `onDue(localDateString(now))` once per key.
 */
export async function checkMorningSchedule(options: {
  readonly runsDir: string;
  readonly nextTarget: Date;
  readonly onDue: (date: string) => Promise<void>;
  readonly now?: () => Date;
}): Promise<{ readonly ran: boolean; readonly nextTarget: Date; readonly runKey?: string }> {
  const now = options.now?.() ?? new Date();
  if (now.getTime() < options.nextTarget.getTime()) {
    return { ran: false, nextTarget: options.nextTarget };
  }
  const saved = await readSchedule(options.runsDir);
  const date = localDateString(now);
  const alreadyRanToday = saved.lastRunAt !== undefined && localDateString(new Date(saved.lastRunAt)) === date;
  if (alreadyRanToday) {
    return { ran: false, nextTarget: nextDailySlot(new Date(now.getTime() + 1000), options.nextTarget.getHours(), options.nextTarget.getMinutes()) };
  }
  const schedule = {
    scheduleId: "sedena-morning-report",
    taskId: "morning-report",
    cadence: "daily" as const,
    ...(saved.lastRunAt ? { lastRunAt: saved.lastRunAt } : {})
  };
  const plan = planOmegaDurableTaskSchedule({ schedule, now: now.toISOString(), force: true });
  let ran = false;
  let runKey: string | undefined;

  if (plan.due) {
    await runDueOmegaDurableTaskSchedules({
      schedules: [schedule],
      now: now.toISOString(),
      force: true,
      queue: {
        queueDueTask: async (duePlan, ctx) => {
          if (saved.lastRunKey === ctx.scheduleRunKey) return false;
          runKey = omegaDurableTaskScheduleRunKey(duePlan);
          await options.onDue(date);
          await writeSchedule(options.runsDir, { lastRunAt: now.toISOString(), lastRunKey: ctx.scheduleRunKey });
          ran = true;
          return true;
        }
      }
    });
  }
  const nextTarget = nextDailySlot(new Date(now.getTime() + 1000), options.nextTarget.getHours(), options.nextTarget.getMinutes());
  return { ran, nextTarget, ...(runKey ? { runKey } : {}) };
}

export function startMorningSchedule(options: {
  readonly runsDir: string;
  readonly onDue: (date: string) => Promise<void>;
  readonly hour?: number;
  readonly minute?: number;
  readonly pollMs?: number;
  readonly onError?: (err: unknown) => void;
}): () => void {
  const start = new Date();
  let nextTarget = nextDailySlot(start, options.hour ?? 7, options.minute ?? 0);
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const res = await checkMorningSchedule({ runsDir: options.runsDir, nextTarget, onDue: options.onDue });
      nextTarget = res.nextTarget;
    } catch (err) {
      options.onError?.(err);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), options.pollMs ?? 30_000);
  timer.unref();
  return () => clearInterval(timer);
}
