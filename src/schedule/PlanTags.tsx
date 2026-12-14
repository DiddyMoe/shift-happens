import type { Schedule } from "../lib/schedules";

export function ScheduleStatusTag({ schedule }: { schedule: Schedule }) {
  if (schedule.archived_at)
    return <span className="tag tag-archived">Archived</span>;
  return schedule.status === "final" ? (
    <span className="tag tag-final">Final</span>
  ) : (
    <span className="tag tag-draft">Draft</span>
  );
}

/** Status tags for a plan; an archived plan also keeps its draft/final state. */
export function PlanTags({
  schedule,
  current,
}: {
  schedule: Schedule;
  current: boolean;
}) {
  return (
    <>
      {schedule.archived_at && (
        <span className="tag tag-muted">
          {schedule.status === "final" ? "Final" : "Draft"}
        </span>
      )}
      <ScheduleStatusTag schedule={schedule} />
      {current && <span className="tag tag-current">Current</span>}
    </>
  );
}
