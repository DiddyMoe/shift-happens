import { Link } from "react-router";
import { useMemo } from "react";
import { entryHours } from "../availability/intervalPreview";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import {
  availabilityLabels,
  upcomingEntries,
  ptoLabels,
} from "../lib/availabilityPto";
import { boardShiftClock, positionLabel } from "../lib/board";
import { formatHours } from "../lib/duration";
import { useLocalToday } from "../hooks/useLocalToday";
import type { Assignment, Schedule } from "../lib/schedules";
import {
  validateSchedule,
  validationCodeLabel,
  type Finding,
} from "../lib/validation";
import { LoadError } from "../RecordControls";
import { ScheduleStatusTag } from "../schedule/PlanTags";

function statusLabel(f: Finding) {
  switch (f.code) {
    case "approved_pto_conflict":
      return "Approved PTO";
    case "requested_pto_overlap":
      return "Requested PTO";
    case "overtime_week_exceeded":
      return "Overtime";
    default:
      return validationCodeLabel(f.code);
  }
}

function AssignedShifts({
  schedule,
  shifts,
  minutes,
  loading,
}: {
  loading: boolean;
  schedule: Schedule;
  shifts: readonly Assignment[];
  minutes: number;
}) {
  // Keep the schedule-wide check mounted as individual employees load.
  const validation = useCommandQuery(
    schedule.id + ":" + schedule.revision,
    () => validateSchedule(schedule.id),
  );
  useOtherScreenChanges(validation.reload);
  const checked =
    shifts.length &&
    !validation.stale &&
    !validation.error &&
    !validation.loading
      ? validation.data
      : null;
  const tagsByShift = useMemo(() => {
    const tags = new Map<string, Finding[]>();
    if (!checked) return tags;
    const employeeId = shifts[0]?.assigned_employee_id;
    for (const shift of shifts) tags.set(shift.id, []);
    for (const finding of checked.findings) {
      if (finding.assignment_id) tags.get(finding.assignment_id)?.push(finding);
      if (finding.counterpart_assignment_id)
        tags.get(finding.counterpart_assignment_id)?.push(finding);
      if (
        finding.code !== "overtime_week_exceeded" ||
        finding.employee_id !== employeeId
      )
        continue;
      const { period_start: start, period_end_exclusive: end } =
        finding.context;
      if (typeof start !== "string" || typeof end !== "string") continue;
      for (const shift of shifts)
        if (shift.schedule_date >= start && shift.schedule_date < end)
          tags.get(shift.id)?.push(finding);
    }
    return tags;
  }, [checked, shifts]);
  if (loading) return <p role="status">Loading scheduled shifts…</p>;
  return (
    <section>
      <header>
        <h3>{schedule.name}</h3>
        <ScheduleStatusTag schedule={schedule} />
        <strong>{formatHours(minutes)} scheduled</strong>
      </header>
      {validation.error && (
        <LoadError message={validation.error} onRetry={validation.reload} />
      )}
      {validation.loading && <p role="status">Checking shift rules…</p>}
      {checked && (!checked.complete || checked.truncated) && (
        <p className="notice notice-warn">Some rule results are unavailable.</p>
      )}
      {!shifts.length ? (
        <p className="muted">No shifts scheduled for this employee.</p>
      ) : (
        <ul className="employee-shifts">
          {shifts.map((a) => {
            const to = `/?id=${encodeURIComponent(schedule.id)}&assignment=${encodeURIComponent(a.id)}`;
            const tags = tagsByShift.get(a.id) ?? [];
            return (
              <li key={a.id}>
                <Link to={to}>
                  <span>
                    {a.operational_day_label}, {a.schedule_date} ·{" "}
                    {positionLabel(a)} · {boardShiftClock(a)}
                  </span>
                  {tags.map((f) => (
                    <span
                      key={f.id}
                      className={`tag ${f.severity === "error" ? "tag-danger" : "tag-warn"}`}
                      title={f.message}
                    >
                      {statusLabel(f)}
                    </span>
                  ))}
                  {a.locked && <span className="tag">Locked</span>}
                  <span aria-hidden="true">›</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function EmployeeSchedule({
  employeeId,
  schedule,
  shifts,
  minutes,
  error,
  loading,
  onRetry,
}: {
  employeeId: string;
  schedule: Schedule | null;
  shifts: readonly Assignment[];
  minutes: number;
  error: string;
  loading: boolean;
  onRetry: () => void;
}) {
  const today = useLocalToday();
  const timeOff = useCommandQuery(employeeId + today, () =>
    upcomingEntries(employeeId, today),
  );
  const remaining =
    (timeOff.data?.[0]?.total ?? 0) - (timeOff.data?.length ?? 0);
  useOtherScreenChanges(timeOff.reload);
  const to = "/availability-pto?employee=" + encodeURIComponent(employeeId);
  return (
    <div className="employee-schedule">
      <section>
        <header>
          <h3>Upcoming availability &amp; PTO</h3>
          <Link to={to}>Open Availability &amp; PTO →</Link>
        </header>
        {timeOff.error ? (
          <LoadError message={timeOff.error} onRetry={timeOff.reload} />
        ) : timeOff.loading ? (
          <p role="status">Loading entries…</p>
        ) : !timeOff.data?.length ? (
          <p className="muted">No upcoming entries.</p>
        ) : (
          <ul>
            {timeOff.data.map((entry) => (
              <li
                key={
                  (entry.status === null ? "availability:" : "pto:") + entry.id
                }
              >
                <strong>
                  {entry.status !== null
                    ? ptoLabels[entry.status] + " PTO"
                    : availabilityLabels[entry.entry_type]}
                </strong>{" "}
                · {entry.start_date}
                {entry.end_date !== entry.start_date
                  ? " – " + entry.end_date
                  : ""}{" "}
                · {entryHours(entry)}
              </li>
            ))}
            {remaining > 0 && <li>+{remaining} more</li>}
          </ul>
        )}
      </section>
      {error ? (
        <LoadError message={error} onRetry={onRetry} />
      ) : schedule ? (
        <AssignedShifts
          schedule={schedule}
          shifts={shifts}
          minutes={minutes}
          loading={loading}
        />
      ) : loading ? (
        <p role="status">Loading schedule…</p>
      ) : (
        <p className="muted">No current schedule to show.</p>
      )}
    </div>
  );
}
