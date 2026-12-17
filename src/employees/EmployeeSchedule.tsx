import { Link } from "react-router";
import { useEffect, useMemo, type ReactNode } from "react";
import { onAppEvent } from "../lib/appEvents";
import { entryHours } from "../availability/intervalPreview";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import {
  availabilityLabels,
  entryTagClass,
  upcomingEntries,
  ptoLabels,
} from "../lib/availabilityPto";
import { boardShiftClock, positionWithSlot } from "../lib/board";
import { formatHours } from "../lib/duration";
import { displayLocalDateWithWeekday } from "../lib/localDate";
import { useLocalToday } from "../hooks/useLocalToday";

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
        `• ${displayLocalDateWithWeekday(a.schedule_date)} — ${positionWithSlot(a)} (${boardShiftClock(a)})`,
    ),
  ].join("\n");

  if (loading) return <p role="status">Loading scheduled shifts…</p>;
  return (
    <section>
      <header>
        <h3>{schedule.name}</h3>
        <ScheduleStatusTag schedule={schedule} />
        <strong>{formatHours(minutes)} scheduled</strong>
        {shifts.length > 0 && (
          <span style={{ marginLeft: "auto" }}>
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
      {validation.loading && <p role="status">Checking shift rules…</p>}
      {checked && (!checked.complete || checked.truncated) && (
        <p className="notice notice-warn">Some rule results are unavailable.</p>
      )}
      {!shifts.length ? (
        <p className="muted">No shifts scheduled for this employee.</p>
      ) : (
        <ul className="employee-shifts">
          {shifts.map((a) => {
            const to = `${scheduleHref(schedule.id)}&assignment=${encodeURIComponent(a.id)}`;
            const tags = tagsByShift.get(a.id) ?? [];
            return (
              <li key={a.id}>
                <Link to={to} className="emp-shift-link">
                  <span className="display emp-shift-date">
                    {displayLocalDateWithWeekday(a.schedule_date)}
                  </span>
                  <span className="emp-shift-role">{positionWithSlot(a)}</span>
                  <span className="display emp-shift-clock">
                    {boardShiftClock(a)}
                  </span>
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

export function EmployeeSchedule({
  employeeId,
  schedule,
  shifts,
  minutes,
  error,
  loading,
  onRetry,
  children,
}: {
  employeeId: string;
  schedule: Schedule | null;
  shifts: readonly Assignment[];
  minutes: number;
  error: string;
  loading: boolean;
  onRetry: () => void;
  /** Shown after the scheduled shifts, e.g. the set schedule editor. */
  children?: ReactNode;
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
          <ul className="emp-upcoming-list">
            {timeOff.data.map((entry) => {
              const kind =
                entry.status !== null ? entry.status : entry.entry_type;
              const label =
                entry.status !== null
                  ? ptoLabels[entry.status] + " PTO"
                  : availabilityLabels[entry.entry_type];
              return (
                <li
                  key={
                    (entry.status === null ? "availability:" : "pto:") +
                    entry.id
                  }
                  className="emp-upcoming-item"
                >
                  <span className={entryTagClass[kind]}>{label}</span>
                  <span className="display emp-upcoming-dates">
                    {displayLocalDateWithWeekday(entry.start_date)}
                    {entry.end_date !== entry.start_date
                      ? " – " + displayLocalDateWithWeekday(entry.end_date)
                      : ""}
                  </span>
                  <span className="emp-upcoming-hours">
                    {entryHours(entry)}
                  </span>
                </li>
              );
            })}
            {remaining > 0 && (
              <li className="emp-upcoming-more-row">
                <Link to={to} className="emp-upcoming-more">
                  +{remaining} more in Availability &amp; PTO →
                </Link>
              </li>
            )}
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
      {children}
    </div>
  );
}
