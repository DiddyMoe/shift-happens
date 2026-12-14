import { useAsyncQuery } from "../hooks/useCommandQuery";
import { readCommandResult } from "../lib/ipc";
import { getCandidates, type Candidates } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";

// Availability, PTO and employee edits can change eligibility without changing
// either revision. Suspend reads while the workspace refreshes those inputs.
export function useAssignmentCandidates(
  schedule: Schedule | undefined,
  shift: Assignment | null | undefined,
  refresh: number | null,
  reviewed?: () => Candidates | null,
) {
  const key =
    refresh !== null &&
    schedule?.status === "draft" &&
    !schedule.archived_at &&
    shift &&
    !shift.locked
      ? JSON.stringify([
          schedule.id,
          schedule.revision,
          shift.id,
          shift.revision,
          refresh,
        ])
      : null;
  function matches(data: Candidates) {
    return (
      data.schedule_id === schedule?.id &&
      data.schedule_revision === schedule.revision &&
      data.assignment_id === shift?.id &&
      data.assignment_revision === shift.revision
    );
  }
  const query = useAsyncQuery(key, async () => {
    // Dragging the inspected shift can reuse its current eligibility read.
    // The workspace clears that read while rule inputs are refreshing.
    const current = reviewed?.();
    if (current && matches(current)) return current;
    return readCommandResult(await getCandidates(schedule!.id, shift!.id));
  });
  // useAsyncQuery retains previous results while reloading and on errors.
  // A previous eligibility decision must never be offered for a new shift.
  const data = query.currentData;
  if (data && !matches(data)) {
    return {
      data: null,
      loading: false,
      error:
        "This schedule changed while checking candidates. Reload the schedule.",
    };
  }
  return { data, loading: query.loading, error: query.error };
}
