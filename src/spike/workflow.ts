/**
 * Spike A: a 5-step workflow that survives kill -9, built only on Omega's own checkpoint and resume APIs.
 *
 * - `defineWorkflow` builds the graph: input -> step1 ... step5 -> final, one step per superstep.
 * - `createWorkflowCheckpointer({ store: new FileWorkflowRunStore(file), durability: "sync" })` saves every
 *   checkpoint to Omega's file run store, and each write finishes before the next superstep starts.
 * - `app.runWorkflow(workflow, input, { threadId, checkpointer })` continues the thread's newest run: a run whose
 *   process died mid-way resumes from its last saved checkpoint, so finished steps are not run again.
 *
 * Each step sleeps, then appends one line to runs/spike.log. It also writes a "started" line to
 * runs/spike-progress.log first, so the kill test can tell when step 3 is in flight.
 */
import { appendFile, mkdir } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import {
  FileWorkflowRunStore,
  createOmega,
  createWorkflowCheckpointer,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflowRunOutput,
  type AgentWorkflowStreamEvent,
  type WorkflowThreadStateSnapshot
} from "@future-agi/omega-core";
import { resolveRootDir, resolveWithin } from "../safety/paths.ts";

export const STEP_IDS = ["step1", "step2", "step3", "step4", "step5"] as const;
export type StepId = (typeof STEP_IDS)[number];
export const DEFAULT_STEP_MS = 5_000;
export const DEFAULT_THREAD_ID = "spike";

export interface SpikeOptions {
  /** Directory for spike.log, spike-progress.log and Omega's run store. */
  readonly runsDir: string;
  /** How long each step sleeps before it appends its line. */
  readonly stepMs?: number;
  readonly threadId?: string;
}

export interface SpikeResult {
  /** The checkpoint the run continued from, or undefined when it started fresh. */
  readonly resumedFrom?: WorkflowThreadStateSnapshot;
  /** Steps that had finished before this process started: restored from the checkpoint, not run. */
  readonly skipped: StepId[];
  /** Steps this process actually ran. */
  readonly ran: StepId[];
  readonly output: AgentWorkflowRunOutput;
}

export const spikeLogFile = (runsDir: string) => resolveWithin(resolveRootDir(runsDir), "spike.log");
export const progressLogFile = (runsDir: string) => resolveWithin(resolveRootDir(runsDir), "spike-progress.log");
/** Omega's FileWorkflowRunStore file: one JSON document holding every run record and its checkpoints. */
export const runStoreFile = (runsDir: string) => resolveWithin(resolveRootDir(runsDir), "omega-workflow-runs.json");

const isStepId = (id: string | undefined): id is StepId => STEP_IDS.includes(id as StepId);

function spikeStepTool(runsDir: string, stepMs: number) {
  return tool({
    name: "spike_step",
    description: "Sleep, then append one line to runs/spike.log.",
    inputSchema: { step: "number" },
    execute: async ({ step }: { step: number }) => {
      await appendFile(progressLogFile(runsDir), `step ${step} started pid=${process.pid} at=${new Date().toISOString()}\n`);
      await sleep(stepMs);
      await appendFile(spikeLogFile(runsDir), `step ${step} done pid=${process.pid} at=${new Date().toISOString()}\n`);
      return { step, pid: process.pid };
    }
  });
}

export function spikeWorkflow() {
  return defineWorkflow({
    id: "sedena-spike",
    name: "Sedena spike: five slow steps",
    steps: [
      inputStep(),
      ...STEP_IDS.map((id, index) => toolStep(id, "spike_step", { arguments: { step: index + 1 } })),
      outputStep("final", { inputFrom: "nodes.step5.content" })
    ]
  }).workflow;
}

/** Steps a checkpoint records as finished: the ones that have an output in its state. */
export function finishedSteps(snapshot: WorkflowThreadStateSnapshot | undefined): StepId[] {
  const nodes = snapshot?.state["nodes"];
  if (nodes === null || typeof nodes !== "object" || Array.isArray(nodes)) return [];
  return STEP_IDS.filter((id) => Object.hasOwn(nodes, id));
}

export async function runSpike(options: SpikeOptions): Promise<SpikeResult> {
  const { stepMs = DEFAULT_STEP_MS, threadId = DEFAULT_THREAD_ID } = options;
  const runsDir = resolveRootDir(options.runsDir);
  await mkdir(runsDir, { recursive: true });

  const checkpointer = createWorkflowCheckpointer({
    store: new FileWorkflowRunStore(runStoreFile(runsDir)),
    durability: "sync",
    maxCheckpoints: Infinity
  });
  const app = createOmega({ tools: [spikeStepTool(runsDir, stepMs)] });

  // A thread whose newest checkpoint is still "running" belongs to a process that died mid-run.
  const latest = await app.getWorkflowState(threadId, { checkpointer });
  const resumedFrom = latest?.status === "running" ? latest : undefined;

  const ran: StepId[] = [];
  const onEvent = (event: AgentWorkflowStreamEvent) => {
    if (event.kind === "workflow.step.started" && isStepId(event.nodeId)) ran.push(event.nodeId);
  };
  const output = await app.runWorkflow(spikeWorkflow(), {}, { threadId, checkpointer, onEvent });
  return { resumedFrom, skipped: finishedSteps(resumedFrom), ran, output };
}
