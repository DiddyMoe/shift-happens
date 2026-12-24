import { Link } from "react-router";
import { useEffect, useMemo } from "react";
import { useAnnouncement } from "../lib/announce";
import { onAppEvent } from "../lib/appEvents";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { boardShiftClock, positionWithSlot } from "../lib/board";
import { formatHours } from "../lib/duration";
import { scheduleHref, type Assignment, type Schedule } from "../lib/schedules";
import {
  affectedAssignments,
  validateSchedule,
  validationCodeLabel,
  type Finding,
} from "../lib/validation";
import { CopyButton } from "../components/CopyPath";
import { LoadError } from "../RecordControls";
import { ScheduleStatusTag } from "../schedule/PlanTags";
import { dayText } from "./sentences";

function statusLabel(f: Finding) {
  switch (f.code) {
    case "approved_pto_conflict":
      return "Approved time off";
    case "requested_pto_overlap":
      return "Requested time off";
    case "overtime_week_exceeded":
      return "Overtime";
    default:
      return validationCodeLabel(f.code);
  }
}

/** Every shift they have in the schedule, with what the rules say about it. */
export function EmployeeShifts({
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
  // Every assigned shift has positive paid minutes. The dashboard lets us
  // skip a whole-plan check for unscheduled staff while shifts are loading.
  const validation = useCommandQuery(
    minutes > 0 || shifts.length ? schedule.id + ":" + schedule.revision : null,
    () => validateSchedule(schedule.id),
  );
  // Saving a profile while switching employees can change eligibility
  // without changing either the route or the schedule revision.
  const reload = validation.reload;
  useEffect(
    () =>
      onAppEvent("data-changed", ({ keepFindings }) => {
        if (!keepFindings) reload();
      }),
    [reload],
  );
  useAnnouncement(
    loading
      ? "Loading scheduled shifts…"
      : validation.loading
        ? "Checking shift rules…"
        : null,
  );
  const checked = shifts.length ? validation.currentData : null;
  const tagsByShift = useMemo(() => {
    const tags = new Map<string, Finding[]>();
    if (!checked) return tags;
    const employeeId = shifts[0]?.assigned_employee_id;
    for (const shift of shifts) tags.set(shift.id, []);
    for (const finding of checked.findings) {
      for (const id of affectedAssignments(finding))
        tags.get(id)?.push(finding);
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
  const handout = [
    `${schedule.name} (${formatHours(minutes)} scheduled)`,
    ...shifts.map(
      (a) =>
        `${dayText(a.schedule_date)}, ${boardShiftClock(a)}, ${positionWithSlot(a)}`,
    ),
  ].join("\n");

  if (loading) return <p>Loading scheduled shifts…</p>;
  return (
    <section>
      <header>
        <h3>{schedule.name}</h3>
        <ScheduleStatusTag schedule={schedule} />
        <strong>{formatHours(minutes)} scheduled</strong>
        {shifts.length > 0 && (
          <span>
            <CopyButton
              text={handout}
              label="Copy personal schedule"
              copied="Copied ✓"
            />
          </span>
        )}
      </header>
      {validation.error && (
        <LoadError message={validation.error} onRetry={validation.reload} />
      )}
      {validation.loading && <p>Checking shift rules…</p>}
      {checked && (!checked.complete || checked.truncated) && (
        <p className="notice notice-warn">Some rule results are unavailable.</p>
      )}
      {!shifts.length ? (
        <p className="muted">No shifts in this schedule.</p>
      ) : (
        <ul className="employee-shifts">
          {shifts.map((a) => {
            const to = `${scheduleHref(schedule.id)}&assignment=${encodeURIComponent(a.id)}`;
            const tags = tagsByShift.get(a.id) ?? [];
            return (
              <li key={a.id}>
                <Link to={to} className="emp-shift-link">
                  <span className="emp-shift-date">
                    {dayText(a.schedule_date)}
                  </span>
                  <span className="emp-shift-clock">{boardShiftClock(a)}</span>
                  <span className="emp-shift-role">{positionWithSlot(a)}</span>
                  <span className="emp-shift-tags">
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
                    <span className="emp-shift-arrow" aria-hidden="true">
                      ›
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
