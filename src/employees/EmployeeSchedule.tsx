import { Link } from "react-router";
import { useCommandQuery } from "../hooks/useCommandQuery";
import {
  availabilityLabels,
  listAvailability,
  listPto,
  ptoLabels,
} from "../lib/availabilityPto";
import { boardShiftClock, positionLabel } from "../lib/board";
import { formatHours } from "../lib/duration";
import { readCommandResult } from "../lib/ipc";
import { currentLocalCalendarMonth } from "../lib/localDate";
import type { Assignment, Schedule } from "../lib/schedules";
import {
  validateSchedule,
  validationCodeLabel,
  type Finding,
} from "../lib/validation";
import { LoadError } from "../RecordControls";
import { ScheduleStatusTag } from "../ScheduleBoard";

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
  onLeave,
}: {
  schedule: Schedule;
  shifts: readonly Assignment[];
  minutes: number;
  onLeave: (to: string) => boolean;
}) {
  const validation = useCommandQuery(
    schedule.id + ":" + schedule.revision,
    () => validateSchedule(schedule.id),
  );
  const findings = validation.stale ? [] : (validation.data?.findings ?? []);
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
      {validation.data &&
        (!validation.data.complete || validation.data.truncated) && (
          <p className="notice notice-warn">
            Some rule results are unavailable.
          </p>
        )}
      {!shifts.length ? (
        <p className="muted">No shifts scheduled for this employee.</p>
      ) : (
        <ul className="employee-shifts">
          {shifts.map((a) => {
            const to = `/?id=${encodeURIComponent(schedule.id)}&assignment=${encodeURIComponent(a.id)}`;
            const tags = findings.filter((f) => {
              if (
                f.assignment_id === a.id ||
                f.counterpart_assignment_id === a.id
              )
                return true;
              // Overtime is reported for the employee's workweek, without an assignment id.
              const { period_start: start, period_end_exclusive: end } =
                f.context;
              return (
                f.code === "overtime_week_exceeded" &&
                f.employee_id === a.assigned_employee_id &&
                typeof start === "string" &&
                typeof end === "string" &&
                a.schedule_date >= start &&
                a.schedule_date < end
              );
            });
            return (
              <li key={a.id}>
                <Link
                  to={to}
                  onClick={(e) => {
                    if (!onLeave(to)) e.preventDefault();
                  }}
                >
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
  onLeave,
}: {
  employeeId: string;
  schedule: Schedule | null;
  shifts: readonly Assignment[];
  minutes: number;
  error: string;
  loading: boolean;
  onRetry: () => void;
  onLeave: (to: string) => boolean;
}) {
  const now = new Date();
  const today =
    currentLocalCalendarMonth(now) +
    "-" +
    String(now.getDate()).padStart(2, "0");
  const timeOff = useCommandQuery(employeeId + today, async () => {
    const filters = {
      employee_id: employeeId,
      filter: "active" as const,
      start_date: today,
      end_date: null,
    };
    const [availability, pto] = await Promise.all([
      listAvailability(filters, null),
      listPto(filters, null),
    ]);
    const data = [
      ...readCommandResult(availability),
      ...readCommandResult(pto).filter(
        (p) => p.status === "approved" || p.status === "requested",
      ),
    ].sort((a, b) => a.start_date.localeCompare(b.start_date));
    return { status: "success" as const, data };
  });
  const to = "/availability-pto?employee=" + encodeURIComponent(employeeId);
  return (
    <div className="employee-schedule">
      <section>
        <header>
          <h3>Upcoming availability &amp; PTO</h3>
          <Link
            to={to}
            onClick={(e) => {
              if (!onLeave(to)) e.preventDefault();
            }}
          >
            Open Availability &amp; PTO →
          </Link>
        </header>
        {timeOff.error ? (
          <LoadError message={timeOff.error} onRetry={timeOff.reload} />
        ) : timeOff.loading ? (
          <p role="status">Loading entries…</p>
        ) : !timeOff.data?.length ? (
          <p className="muted">No upcoming entries.</p>
        ) : (
          <ul>
            {timeOff.data.slice(0, 4).map((entry) => (
              <li key={entry.id}>
                <strong>
                  {"status" in entry
                    ? ptoLabels[entry.status] + " PTO"
                    : availabilityLabels[entry.entry_type]}
                </strong>{" "}
                · {entry.start_date}
                {entry.end_date !== entry.start_date
                  ? " – " + entry.end_date
                  : ""}{" "}
                ·{" "}
                {entry.is_full_day
                  ? "All day"
                  : entry.start_time + "–" + entry.end_time}
              </li>
            ))}
            {timeOff.data.length > 4 && (
              <li>+{timeOff.data.length - 4} more</li>
            )}
          </ul>
        )}
      </section>
      {error ? (
        <LoadError message={error} onRetry={onRetry} />
      ) : loading ? (
        <p role="status">Loading current schedule…</p>
      ) : schedule ? (
        <AssignedShifts
          schedule={schedule}
          shifts={shifts}
          minutes={minutes}
          onLeave={onLeave}
        />
      ) : (
        <p className="muted">No current schedule to show.</p>
      )}
    </div>
  );
}
