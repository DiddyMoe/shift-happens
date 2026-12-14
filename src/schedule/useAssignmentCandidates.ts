import { useCommandQuery } from "../hooks/useCommandQuery";
import { getCandidates } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";

// Availability, PTO and employee edits can change eligibility without changing
// either revision. Suspend reads while the workspace refreshes those inputs.
export function useAssignmentCandidates(
  schedule: Schedule | undefined,
  shift: Assignment | null | undefined,
  refresh: number | null,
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
  const query = useCommandQuery(key, () =>
    getCandidates(schedule!.id, shift!.id),
  );
  // useCommandQuery retains previous results while reloading and on errors.
  // A previous eligibility decision must never be offered for a new shift.
  const data =
    key && !query.loading && !query.error && !query.stale ? query.data : null;
  if (
    data &&
    (data.schedule_id !== schedule?.id ||
      data.schedule_revision !== schedule.revision ||
      data.assignment_id !== shift?.id ||
      data.assignment_revision !== shift.revision)
  ) {
    return {
      data: null,
      loading: false,
      error:
        "This schedule changed while checking candidates. Reload the schedule.",
    };
  }
  return { data, loading: query.loading, error: query.error };
}
