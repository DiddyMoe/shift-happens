import { useMemo, useState, type KeyboardEvent } from "react";
import { Link } from "react-router";
import {
  availabilityLabels,
  ptoLabels,
  type AvailabilityEntry,
  type PtoEntry,
} from "../lib/availabilityPto";
import { positionLabel, positionWithSlot, shiftClock } from "../lib/board";
import {
  shortMonths,
  shortWeekdays,
  sundayFirst,
  weekdayOffset,
} from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import { parseLocalDate } from "../lib/localDate";
import { scheduleHref, type Assignment, type Schedule } from "../lib/schedules";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import { scheduleDays } from "./scheduleStats";
import { dayText } from "./sentences";

interface TimeOff {
  availability: readonly AvailabilityEntry[];
  pto: readonly PtoEntry[];
}

/** Everything that keeps them away on one date, the firmest first. An entry
 * for part of the day never hides one for the whole day. */
function awayOn(date: string, { availability, pto }: TimeOff) {
  const covers = (entry: { start_date: string; end_date: string }) =>
    entry.start_date <= date && entry.end_date >= date;
  const away = (
    entry: AvailabilityEntry | PtoEntry,
    label: string,
    hatch: string,
  ) => ({
    hatch: entry.is_full_day ? hatch : "",
    text: entry.is_full_day
      ? label
      : `${label} ${entry.start_time}–${entry.end_time}`,
  });
  const leave = (status: "approved" | "requested", hatch: string) =>
    pto
      .filter((entry) => entry.status === status && covers(entry))
      .map((entry) => away(entry, `${ptoLabels[status]} time off`, hatch));
  const entries = [
    ...leave("approved", "hatch-off"),
    ...availability
      .filter(
        (entry) =>
          (entry.entry_type === "unavailable" ||
            entry.entry_type === "hard_block") &&
          covers(entry),
      )
      .map((entry) =>
        away(entry, availabilityLabels[entry.entry_type], "hatch-off"),
      ),
    ...leave("requested", "hatch-asked"),
  ];
  if (!entries.length) return null;
  return {
    hatch: entries.find((entry) => entry.hatch)?.hatch ?? "",
    text: [...new Set(entries.map((entry) => entry.text))].join(", "),
  };
}

/** One small box for each day of the schedule. A shift opens on the board. */
export function ScheduleStrip({
  schedule,
  shifts,
  timeOff,
  workweekStart = "sunday",
}: {
  schedule: Schedule;
  /** Null while the shifts are not known. */
  shifts: readonly Assignment[] | null;
  timeOff: TimeOff | null;
  workweekStart?: Weekday;
}) {
  const days = useMemo(() => {
    const byDate = new Map<string, Assignment[]>();
    for (const shift of shifts ?? []) {
      const day = byDate.get(shift.schedule_date) ?? [];
      day.push(shift);
      byDate.set(shift.schedule_date, day);
    }
    return scheduleDays(schedule).map((date) => ({
      date,
      shifts: byDate.get(date) ?? [],
      away: timeOff ? awayOn(date, timeOff) : null,
    }));
  }, [schedule, shifts, timeOff]);
  const [current, setCurrent] = useState<string | null>(null);
  const links = days.filter((day) => day.shifts.length).map((day) => day.date);
  // One stop for Tab. The arrow keys go from shift to shift.
  const stop = current && links.includes(current) ? current : links[0];

  function onKeyDown(event: KeyboardEvent<HTMLOListElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const rows = [...event.currentTarget.querySelectorAll("a")];
    const at = rows.findIndex((link) => link === document.activeElement);
    const next =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? at + 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? at - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? rows.length - 1
              : null;
    if (at < 0 || next === null) return;
    event.preventDefault();
    rows[next]?.focus();
  }

  const startIdx = sundayFirst.indexOf(workweekStart);
  const orderedWeekdays = useMemo(
    () => [
      ...shortWeekdays.slice(startIdx),
      ...shortWeekdays.slice(0, startIdx),
    ],
    [startIdx],
  );
  const firstParsed = days[0] ? parseLocalDate(days[0].date) : null;
  const leadingBlanks = firstParsed?.ok
    ? weekdayOffset(firstParsed.value, workweekStart)
    : 0;

  return (
    <div className="person-days-wrap">
      <div className="person-days-head" aria-hidden="true">
        {orderedWeekdays.map((wd) => (
          <span key={wd}>{wd}</span>
        ))}
      </div>
      <ol
        className="person-days"
        aria-label="Each day of the schedule"
        onKeyDown={onKeyDown}
      >
        {Array.from({ length: leadingBlanks }, (_, idx) => (
          <li
            key={`pad-${idx}`}
            className="person-day-pad"
            aria-hidden="true"
          />
        ))}
        {days.map(({ date, shifts: worked, away }, idx) => {
          const first = worked[0];
          const dayNum = Number(date.slice(8));
          const monthIdx = Number(date.slice(5, 7)) - 1;
          const prevMonth = idx > 0 ? days[idx - 1]!.date.slice(0, 7) : null;
          const isMonthBoundary = idx === 0 || date.slice(0, 7) !== prevMonth;
          const words = [
            dayText(date),
            ...worked.map(
              (shift) => `${positionWithSlot(shift)} ${shiftClock(shift)}`,
            ),
            ...(away ? [away.text] : []),
            ...(first || away || !shifts ? [] : ["no shift"]),
          ].join(", ");
          const number = (
            <span
              className={`person-day-number${isMonthBoundary ? " is-month-start" : ""}`}
              aria-hidden="true"
            >
              {isMonthBoundary
                ? `${shortMonths[monthIdx] ?? ""} ${dayNum}`
                : dayNum}
            </span>
          );
          return (
            <li key={date}>
              {first ? (
                <Link
                  to={`${scheduleHref(schedule.id)}&assignment=${encodeURIComponent(first.id)}`}
                  className={`person-day is-worked ${timeOfDayClass[timeOfDayOf(first)]}`}
                  title={words}
                  aria-label={words}
                  tabIndex={date === stop ? 0 : -1}
                  onFocus={() => setCurrent(date)}
                >
                  {number}
                  <b>
                    {positionLabel(first)}
                    {worked.length > 1 ? ` +${worked.length - 1}` : ""}
                  </b>
                </Link>
              ) : (
                <span
                  className={`person-day${away?.hatch ? ` ${away.hatch}` : ""}`}
                  title={words}
                >
                  {number}
                  <span className="visually-hidden">{words}</span>
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
