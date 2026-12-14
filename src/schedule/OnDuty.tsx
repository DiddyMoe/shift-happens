import { shortWeekdays } from "../lib/calendar";
import { useMemo, useState } from "react";
import { previousDate } from "../availability/intervalPreview";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { employeeLabel, isOpen, positionLabel } from "../lib/board";
import { readCommandResult } from "../lib/ipc";
import { staffLabels } from "../lib/staffLabels";
import {
  getSchedule,
  listAssignments,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import {
  type AssignmentIssue,
  blockingAssignments,
  provisionalCoverage,
  validateSchedule,
} from "../lib/validation";
import { LoadError } from "../RecordControls";

function localClock() {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

const clock = (minutes: number) =>
  String(Math.floor(minutes / 60)).padStart(2, "0") +
  ":" +
  String(minutes % 60).padStart(2, "0");
const stamp = (value: string) => value.slice(0, 16).replace("T", " ");

async function loadPrevious(schedule: Schedule, date: string) {
  const [rows, validation] = await Promise.all([
    listAssignments(schedule.id, date),
    validateSchedule(schedule.id),
  ]);
  const current = readCommandResult(await getSchedule(schedule.id));
  if (
    current.revision !== schedule.revision ||
    current.status !== "final" ||
    current.archived_at
  )
    throw new Error(
      "The previous schedule changed. Reopen the board to choose a current final.",
    );
  const report = readCommandResult(validation);
  return {
    rows: readCommandResult(rows),
    blocked: blockingAssignments(report),
    provisional: provisionalCoverage(report),
  };
}

export function OnDuty({
  date,
  days,
  startDate,
  endDate,
  schedules,
  assignments,
  issues,
  coverageNotice,
  onDate,
  onSelect,
  disabled,
  selectedId,
}: {
  date: string;
  days: readonly { date: string; inRange: boolean; weekday: number }[];
  startDate: string;
  endDate: string;
  schedules: readonly Schedule[];
  assignments: readonly Assignment[];
  issues: ReadonlyMap<string, AssignmentIssue> | undefined;
  coverageNotice: string | undefined;
  onDate: (date: string) => void;
  onSelect: ((assignment: Assignment) => void) | undefined;
  disabled: boolean;
  selectedId: string;
}) {
  const [minute, setMinute] = useState(localClock);
  const [choice, setChoice] = useState("");
  const first = date === startDate;
  const carryOut = date > endDate;
  const previousDay = previousDate(startDate);
  const options = useMemo(
    () =>
      schedules.filter(
        (s) =>
          s.status === "final" &&
          !s.archived_at &&
          s.end_date === previousDay &&
          s.end_date < startDate,
      ),
    [schedules, previousDay, startDate],
  );
  const prior = first ? options.find((s) => s.id === choice) : undefined;
  const adjacent = useAsyncQuery(
    prior ? prior.id + ":" + prior.revision : null,
    () => loadPrevious(prior!, startDate),
  );
  const extra =
    prior && !adjacent.stale && !adjacent.loading && !adjacent.error
      ? adjacent.data
      : null;
  // Stored workplace times are ISO civil values. An exact end belongs to the next shift.
  // Index by actual date once, so moving the cursor only visits this day's shifts.
  const byDate = useMemo(() => {
    const map = new Map<string, Assignment[]>();
    function add(key: string, row: Assignment) {
      const group = map.get(key);
      if (group) group.push(row);
      else map.set(key, [row]);
    }
    for (const a of assignments) {
      const start = a.actual_start_datetime.slice(0, 10);
      const end = a.actual_end_datetime.slice(0, 10);
      add(start, a);
      if (end !== start && a.actual_end_datetime.slice(11) !== "00:00:00")
        add(end, a);
    }
    return map;
  }, [assignments]);
  const dayRows = useMemo(() => {
    const current = byDate.get(date) ?? [];
    const combined = extra?.rows.length
      ? [...current, ...extra.rows]
      : [...current];
    combined.sort(
      (a, b) =>
        a.coverage_sort_order_snapshot - b.coverage_sort_order_snapshot ||
        a.actual_start_datetime.localeCompare(b.actual_start_datetime),
    );
    return extra?.rows.length
      ? staffLabels([], combined).assignments(combined)
      : combined;
  }, [byDate, date, extra]);
  const time = clock(minute);
  const at = date + "T" + time + ":00";
  const active = dayRows.filter(
    (a) => a.actual_start_datetime <= at && at < a.actual_end_datetime,
  );
  // Only move the clock on selection. Moving the slider or browsing another
  // date with the inspector open must leave the user's chosen time intact.
  const [followed, setFollowed] = useState("");
  if (selectedId !== followed) {
    setFollowed(selectedId);
    const shift = dayRows.find((a) => a.id === selectedId);
    if (shift && !active.includes(shift)) {
      const start = shift.actual_start_datetime;
      setMinute(
        start.slice(0, 10) < date
          ? 0
          : Number(start.slice(11, 13)) * 60 + Number(start.slice(14, 16)),
      );
    }
  }
  const blocked = (a: Assignment) =>
    issues?.get(a.id)?.severity === "error" || extra?.blocked.has(a.id);
  const people = new Map<string, number>();
  for (const a of active) {
    const id = a.assigned_employee_id;
    if (id && !isOpen(a) && !blocked(a))
      people.set(id, (people.get(id) ?? 0) + 1);
  }
  const missing = active.length - people.size;
  const provisional =
    coverageNotice || extra?.provisional || (first && !extra) || carryOut;
  return (
    <div className="handoff">
      <div className="handoff-days" role="group" aria-label="Calendar day">
        {days.map((d) => (
          <button
            key={d.date}
            type="button"
            disabled={!d.inRange}
            aria-pressed={date === d.date}
            onClick={() => onDate(d.date)}
          >
            <strong>
              {shortWeekdays[d.weekday]} {Number(d.date.slice(-2))}
            </strong>
            <span>{d.date.slice(0, 7)}</span>
          </button>
        ))}
      </div>
      <div className="handoff-main">
        <header>
          <h3>
            {date} · {time}
          </h3>
          <div className="cluster">
            <label>
              On duty at{" "}
              <input
                type="time"
                required
                value={time}
                onChange={(e) => {
                  if (e.target.value) setMinute(e.target.valueAsNumber / 60000);
                }}
              />
            </label>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setMinute(localClock())}
            >
              Current time
            </button>
          </div>
        </header>
        <input
          className="duty-cursor"
          type="range"
          min={0}
          max={1439}
          value={minute}
          aria-label="Time of day"
          aria-valuetext={time}
          onChange={(e) => setMinute(e.target.valueAsNumber)}
        />
        <div className="duty-hours">
          {[0, 360, 720, 1080, 1439].map((m) => (
            <button
              className="btn-link"
              type="button"
              key={m}
              onClick={() => setMinute(m)}
            >
              {clock(m)}
            </button>
          ))}
        </div>
        {first && (
          <div className="panel-quiet">
            {options.length > 0 && (
              <label>
                Carry in from previous final
                <select
                  value={choice}
                  onChange={(e) => setChoice(e.target.value)}
                >
                  <option value="">Choose a schedule</option>
                  {options.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {s.end_date}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {adjacent.loading ? (
              <p role="status">Checking previous shifts…</p>
            ) : adjacent.error ? (
              <LoadError message={adjacent.error} onRetry={adjacent.reload} />
            ) : !extra ? (
              <p className="field-help">
                Previous-day shifts are missing from these totals.{" "}
                {options.length
                  ? "Choose a final to include them."
                  : "There is no adjacent final schedule."}
              </p>
            ) : (
              <p className="field-help">
                Previous shifts are read-only.{" "}
                {extra.provisional &&
                  "Coverage from the previous schedule is provisional. Review its issues."}
              </p>
            )}
          </div>
        )}
        {carryOut && (
          <p className="notice notice-warn">
            Only shifts from this schedule are shown. Totals exclude shifts from
            the next schedule.
          </p>
        )}
        {coverageNotice && (
          <p className="notice notice-warn">{coverageNotice}</p>
        )}
        <header role="status">
          <strong>
            {provisional ? "Provisional · " : ""}
            {people.size} {people.size === 1 ? "person" : "people"} on duty ·{" "}
            {active.length} {active.length === 1 ? "position" : "positions"}
          </strong>
          {missing > 0 ? (
            <em>{missing} uncovered</em>
          ) : (
            !provisional && active.length > 0 && <b>All covered</b>
          )}
        </header>
        {active.length === 0 && (
          <p className="muted">
            No shifts at this time in the loaded schedule data.
          </p>
        )}
        <div className="duty-list">
          {active.map((a) => {
            const external = a.schedule_id === prior?.id;
            const overlap = (people.get(a.assigned_employee_id ?? "") ?? 0) > 1;
            return (
              <button
                key={a.id}
                type="button"
                className="duty-shift"
                aria-pressed={a.id === selectedId}
                disabled={disabled || external || !onSelect}
                onClick={() => onSelect?.(a)}
              >
                <span>
                  <strong>{positionLabel(a)}</strong> ·{" "}
                  {isOpen(a) ? "Open shift" : employeeLabel(a)}
                </span>
                <span>
                  {stamp(a.actual_start_datetime)} –{" "}
                  {stamp(a.actual_end_datetime)}
                </span>
                <span className="cluster">
                  {a.schedule_date < date && (
                    <span className="tag">
                      {external ? "Previous final" : "Carry-in"}
                    </span>
                  )}
                  {blocked(a) ? (
                    <span className="tag tag-danger">Blocked</span>
                  ) : overlap ? (
                    <span className="tag tag-warn">Double-booked</span>
                  ) : isOpen(a) ? (
                    <span className="tag tag-warn">Open</span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
