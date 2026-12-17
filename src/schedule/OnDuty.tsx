import { displayShiftInterval } from "../lib/localDateTime";
import { shortWeekdays } from "../lib/calendar";
import { useMemo, useState } from "react";
import { previousDate } from "../availability/intervalPreview";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useAnnouncement } from "../lib/announce";
import { plural } from "../lib/text";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { employeeLabel, isOpen, positionWithSlot } from "../lib/board";
import { displayLocalDateWithWeekday } from "../lib/localDate";
import { minutesClock } from "../lib/localTime";
import { magnetStyle } from "../lib/magnetColor";
import { staffLabels } from "../lib/staffLabels";
import {
  planChoiceDetails,
  planLabel,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import {
  type AssignmentIssue,
  blockingAssignments,
  provisionalCoverage,
  loadReviewedAssignments,
} from "../lib/validation";
import { LoadError } from "../RecordControls";
import { TimeInput } from "../components/RecordFields";

function localClock() {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

async function loadPrevious(schedule: Schedule, date: string) {
  const { rows, validation: report } = await loadReviewedAssignments(
    schedule,
    date,
  );
  return {
    rows,
    blocked: blockingAssignments(report),
    provisional: provisionalCoverage(report),
  };
}

export function OnDuty({
  clockMode,
  positionRank,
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
  focusRequest,
}: {
  clockMode: boolean;
  positionRank: (id: string) => number;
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
  focusRequest: number;
}) {
  const [chosenMinute, setMinute] = useState<number | null>(null);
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
  const details = useMemo(() => planChoiceDetails(options), [options]);
  // Keep the selected final reviewed across day and mode switches. Only
  // the first calendar day can include its shifts in coverage.
  const prior = options.find((s) => s.id === choice);
  const adjacent = useAsyncQuery(
    prior ? JSON.stringify([prior.id, prior.revision, startDate]) : null,
    () => loadPrevious(prior!, startDate),
  );
  useOtherScreenChanges(adjacent.reload);
  useAnnouncement(
    clockMode && first && adjacent.loading ? "Checking previous shifts…" : null,
  );
  const extra = clockMode && first ? adjacent.currentData : null;
  // Stored workplace times are ISO civil values. An exact end belongs to the next shift.
  // Index by actual date once, so moving the cursor only visits this day's shifts.
  const byDate = useMemo(() => {
    const map = new Map<string, Assignment[]>();
    if (!clockMode) return map;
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
  }, [assignments, clockMode]);
  const dayRows = useMemo(() => {
    const current = byDate.get(date) ?? [];
    const combined = extra?.rows.length
      ? [...current, ...extra.rows]
      : [...current];
    combined.sort(
      (a, b) =>
        positionRank(a.shift_position_id) - positionRank(b.shift_position_id) ||
        a.coverage_sort_order_snapshot - b.coverage_sort_order_snapshot ||
        a.actual_start_datetime.localeCompare(b.actual_start_datetime),
    );
    return extra?.rows.length
      ? staffLabels([], combined).assignments(combined)
      : combined;
  }, [byDate, date, extra, positionRank]);
  const [followed, setFollowed] = useState("");
  if (!clockMode) {
    // The date can change back to the shift's start day on reopening.
    // Recheck the cursor even when the inspector still holds the same ID.
    if (followed) setFollowed("");
    return null;
  }
  const minute = chosenMinute ?? localClock();
  if (chosenMinute === null) setMinute(minute);
  const time = minutesClock(minute);
  const at = date + "T" + time + ":00";
  const active = dayRows.filter(
    (a) => a.actual_start_datetime <= at && at < a.actual_end_datetime,
  );
  // Only move the clock on selection. Moving the slider or browsing another
  // date with the inspector open must leave the user's chosen time intact.
  const focusKey = `${focusRequest}:${selectedId}`;
  if (focusKey !== followed) {
    setFollowed(focusKey);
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
    <div className="handoff-unified">
      <div className="handoff-day-strip" role="group" aria-label="Calendar day">
        {days.map((d) => {
          const count = (byDate.get(d.date) ?? []).length;
          return (
            <button
              key={d.date}
              type="button"
              className="handoff-day-pill"
              disabled={!d.inRange}
              aria-pressed={date === d.date}
              onClick={() => onDate(d.date)}
            >
              <strong>
                {shortWeekdays[d.weekday]} {Number(d.date.slice(-2))}
              </strong>
              <span className="handoff-day-meta display">
                {count} {count === 1 ? "shift" : "shifts"}
              </span>
            </button>
          );
        })}
      </div>

      <div className="handoff-main">
        <div className="handoff-scrubber-bar duty-scrubber-bar">
          <div className="duty-bar-top">
            <div className="cluster">
              <h3 className="duty-heading">
                {displayLocalDateWithWeekday(date)}
              </h3>
              <span className="handoff-live-badge display">{time}</span>
            </div>
            <div className="cluster">
              <label className="duty-time-field">
                <span>Jump to</span>
                <TimeInput
                  value={time.replace(":", "")}
                  onChange={(hhmm) => {
                    if (hhmm)
                      setMinute(
                        Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2)),
                      );
                  }}
                />
              </label>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setMinute(localClock())}
              >
                Now
              </button>
            </div>
          </div>
          <input
            className="duty-cursor"
            type="range"
            min={0}
            max={1439}
            value={minute}
            aria-label="Time of day"
            aria-valuetext={`${time}, ${provisional ? "provisional, " : ""}${plural(people.size, "person", "people")} on duty, ${missing} uncovered`}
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
                {minutesClock(m)}
              </button>
            ))}
          </div>
        </div>

        {first && (
          <div className="panel-quiet duty-carryin">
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
                      {planLabel(s)}
                      {details.has(s.id) && " · " + details.get(s.id)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {adjacent.loading ? (
              <p className="status-line">Checking previous shifts…</p>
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

        {/* No live role: the text follows the time slider and field, and the
            slider's value text already reads these counts. */}
        <div className="duty-status-bar">
          <strong>
            {provisional ? "Provisional · " : ""}
            {people.size} {people.size === 1 ? "person" : "people"} on duty ·{" "}
            {active.length} {active.length === 1 ? "position" : "positions"}
          </strong>
          {missing > 0 ? (
            <span className="tag tag-warn">{missing} uncovered</span>
          ) : (
            !provisional &&
            active.length > 0 && (
              <span className="tag tag-ok">✓ All covered</span>
            )
          )}
        </div>

        {active.length === 0 && (
          <p className="muted">
            No shifts at this time in the loaded schedule data.
          </p>
        )}
        <div className="onduty-cards-grid">
          {active.map((a) => {
            const external = a.schedule_id === prior?.id;
            const overlap = (people.get(a.assigned_employee_id ?? "") ?? 0) > 1;
            return (
              <button
                key={a.id}
                type="button"
                className={`onduty-card${isOpen(a) ? " is-open" : ""}${a.id === selectedId ? " is-selected" : ""}`}
                style={magnetStyle(a.shift_color_snapshot)}
                aria-pressed={a.id === selectedId}
                disabled={disabled || external || !onSelect}
                onClick={() => onSelect?.(a)}
              >
                <div
                  className="cluster"
                  style={{ justifyContent: "space-between" }}
                >
                  <span className="fine-print">
                    <strong>{positionWithSlot(a)}</strong>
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
                </div>
                <strong>
                  {isOpen(a) ? "Open shift — needs cover" : employeeLabel(a)}
                </strong>
                <span className="display fine-print">
                  {displayShiftInterval(a)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
