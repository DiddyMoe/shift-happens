import type { AssignmentIndex } from "../lib/board";
import { rankCandidates, type RankedCandidate } from "../lib/candidateRanking";
import { readCommandResult } from "../lib/ipc";
import { getCandidates } from "../lib/scheduleEditor";
import type { Assignment } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";

/** Shared top-3 clean cover fetcher used by both IssuesPanel chips and FindingList rows. */
export async function fetchReadyQuickCovers(
  scheduleId: string,
  assignment: Assignment,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
): Promise<readonly RankedCandidate[]> {
  const data = readCommandResult(
    await getCandidates(scheduleId, assignment.id),
  );
  return rankCandidates(data.candidates, assignment, roster, policy)
    .filter((c) => c.tone === "ready" && c.assignable)
    .slice(0, 3);
}
