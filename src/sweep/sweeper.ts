/**
 * The Sweeper (Aedile): after an incident's fix passed every check and had a SonarQube rule key, every other open
 * issue of that rule becomes a sweep item. Each one then runs the same item workflow (Fixer, Verifier, PR) on
 * its own branch `sedena/<incident-id>-sweep-<n>`.
 */
import type { Ledger, RunLog } from "../ledger/ledger.ts";
import type { SonarClient, SonarLookup } from "../tools/sonar.ts";
import type { DiagnosisEvidence } from "../workflow/item.ts";

export interface SweepDeps {
  readonly ledger: Ledger;
  readonly log: RunLog;
  readonly sonar?: Pick<SonarClient, "issuesByRule">;
  /** App folder relative to the git repository root (forward slashes), when SonarQube indexes from repo root. */
  readonly appPath?: string;
  readonly now?: () => Date;
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return end === value.length ? value : value.slice(0, end);
}

/** Creates one sweep item per sibling issue not seen before. Returns the new item ids (none when nothing qualifies). */
export async function queueSiblings(incidentId: string, deps: SweepDeps): Promise<string[]> {
  const { ledger, log } = deps;
  const incident = await ledger.get(incidentId);
  const found = (incident?.evidence["investigate"] as DiagnosisEvidence | undefined)?.sonar;
  if (incident?.kind !== "incident" || incident.state !== "pr_opened" || found?.status !== "found") return [];
  if (!deps.sonar) {
    await log.append({ event: "sweep.skipped", id: incidentId, reason: "SonarQube is not configured" });
    return [];
  }

  let issues;
  try {
    issues = await deps.sonar.issuesByRule(found.ruleKey);
  } catch (err) {
    await log.append({ event: "sweep.skipped", id: incidentId, reason: `SonarQube lookup failed: ${(err as Error).message}` });
    return [];
  }

  const items = await ledger.list();
  const known = new Set<string>();
  for (const item of items) {
    if (item.issueKey) known.add(item.issueKey);
    const sonar = (item.evidence["investigate"] as DiagnosisEvidence | undefined)?.sonar;
    if (sonar?.status === "found") known.add(sonar.issueKey);
  }
  let n = items.filter((i) => i.parentId === incidentId).length;
  const now = (deps.now ?? (() => new Date()))();
  const prefix = deps.appPath ? `${stripTrailingSlashes(deps.appPath)}/` : "";
  const scoped = Boolean(prefix) && found.file.startsWith(prefix);
  const created: string[] = [];
  for (const issue of issues) {
    if (known.has(issue.key) || issue.line === undefined) continue;
    if (scoped && !issue.file.startsWith(prefix)) continue;
    const localFile = prefix && issue.file.startsWith(prefix) ? issue.file.slice(prefix.length) : issue.file;
    known.add(issue.key);
    const id = `${incidentId}-sweep-${++n}`;
    const sonar: SonarLookup = {
      status: "found",
      issueKey: issue.key,
      ruleKey: issue.rule,
      file: issue.file,
      message: issue.message,
      createdDaysAgo: Math.max(0, Math.floor((now.getTime() - Date.parse(issue.creationDate)) / 86_400_000)),
      ...(found.rule ? { rule: found.rule } : {})
    };
    const evidence: DiagnosisEvidence = {
      diagnosis: { cause: `SonarQube rule ${issue.rule} flags ${localFile}:${issue.line}: ${issue.message}`, files: [localFile], lines: [{ file: localFile, start: issue.line, end: issue.endLine ?? issue.line }] },
      sonar
    };
    await ledger.create({ id, kind: "sweep", state: "queued", parentId: incidentId, issueKey: issue.key, evidence: { investigate: evidence } });
    await log.append({ event: "sweep.queued", id, parent: incidentId, issue: issue.key, rule: issue.rule, file: localFile, line: issue.line });
    created.push(id);
  }
  return created;
}
