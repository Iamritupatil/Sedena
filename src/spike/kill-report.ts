/**
 * Reads runs/spike-progress.log ("step N started pid=P") and runs/spike.log ("step N done pid=P") after a kill test
 * and decides, per step, whether it was skipped on resume, resumed, or ran once after the resume.
 */
export type StepOutcome = "finished before the kill, skipped on resume" | "in flight at the kill, resumed" | "ran once after the resume" | "unexpected";

export interface StepVerdict {
  readonly step: number;
  readonly startedBy: number[];
  readonly doneBy: number[];
  readonly outcome: StepOutcome;
}

export interface KillTestReport {
  readonly steps: StepVerdict[];
  readonly pass: boolean;
  readonly failures: string[];
}

const EXPECTED: Record<number, StepOutcome> = {
  1: "finished before the kill, skipped on resume",
  2: "finished before the kill, skipped on resume",
  3: "in flight at the kill, resumed",
  4: "ran once after the resume",
  5: "ran once after the resume"
};

function parse(text: string, verb: "started" | "done"): Map<number, number[]> {
  const byStep = new Map<number, number[]>();
  const pattern = new RegExp(`^step (\\d+) ${verb} pid=(\\d+)`);
  for (const line of text.split(/\r?\n/)) {
    const match = pattern.exec(line);
    if (!match) continue;
    const step = Number(match[1]);
    byStep.set(step, [...(byStep.get(step) ?? []), Number(match[2])]);
  }
  return byStep;
}

function outcomeOf(startedBy: number[], doneBy: number[], killedPid: number): StepOutcome {
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((pid, i) => pid === b[i]);
  const killed = (pid: number) => pid === killedPid;
  if (same(startedBy, [killedPid]) && same(doneBy, [killedPid])) return "finished before the kill, skipped on resume";
  if (startedBy.length === 2 && killed(startedBy[0]!) && !killed(startedBy[1]!) && same(doneBy, [startedBy[1]!])) {
    return "in flight at the kill, resumed";
  }
  if (startedBy.length === 1 && !killed(startedBy[0]!) && same(doneBy, startedBy)) return "ran once after the resume";
  return "unexpected";
}

export function analyzeKillTest(progressText: string, logText: string, killedPid: number): KillTestReport {
  const started = parse(progressText, "started");
  const done = parse(logText, "done");
  const steps: StepVerdict[] = [1, 2, 3, 4, 5].map((step) => {
    const startedBy = started.get(step) ?? [];
    const doneBy = done.get(step) ?? [];
    return { step, startedBy, doneBy, outcome: outcomeOf(startedBy, doneBy, killedPid) };
  });
  const failures = steps
    .filter((s) => s.outcome !== EXPECTED[s.step])
    .map((s) => `step ${s.step}: expected "${EXPECTED[s.step]}", got "${s.outcome}" (started by [${s.startedBy.join(", ")}], done by [${s.doneBy.join(", ")}])`);
  const resumers = new Set(steps.flatMap((s) => [...s.startedBy, ...s.doneBy]).filter((pid) => pid !== killedPid));
  if (resumers.size !== 1) failures.push(`expected exactly one resumed process, saw pids [${[...resumers].join(", ")}]`);
  return { steps, pass: failures.length === 0, failures };
}
