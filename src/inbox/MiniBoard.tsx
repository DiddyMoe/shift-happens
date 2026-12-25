import { Link } from "react-router";
import { isOpen, positionLabel, shiftClock } from "../lib/board";
import { isWeekendOperationalDate } from "../lib/schedulingPolicy";
import { scheduleHref, type Assignment } from "../lib/schedules";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import { dayText } from "./words";

export interface MiniBoardPerson {
  readonly id: string;
  readonly name: string;
}

const CARDS_PER_CELL = 2;

function Cards({
  scheduleId,
  shifts,
  marked,
}: {
  scheduleId: string;
  shifts: readonly Assignment[];
  marked: ReadonlySet<string>;
}) {
  // The changed shift is never the one that doesn't fit.
  const shown = [...shifts]
    .sort((a, b) => Number(marked.has(b.id)) - Number(marked.has(a.id)))
    .slice(0, CARDS_PER_CELL);
  const more = shifts.length - shown.length;
  return (
    <div className="mini-cell">
      {shown.map((shift) => {
        const open = isOpen(shift);
        const changed = marked.has(shift.id);
        const code = positionLabel(shift);
        const href = `${scheduleHref(scheduleId)}&assignment=${encodeURIComponent(shift.id)}`;
        return (
          <Link
            key={shift.id}
            to={href}
            className={`tod-card mini-card-link ${open ? "is-open" : timeOfDayClass[timeOfDayOf(shift)]}${changed ? " is-marked" : ""}`}
            title={`Open ${code}, ${shiftClock(shift)} on the schedule`}
          >
            <b>{code}</b>
            {changed && (
              <span className="visually-hidden"> (the shift you changed)</span>
            )}
          </Link>
        );
      })}
      {more > 0 && <small aria-label={`${more} more`}>+{more}</small>}
    </div>
  );
}

/** One week of the schedule around a changed shift: its open shifts and a few
 * people. `gap` marks an empty place, where a shift was before it was removed. */
export function MiniBoard({
  scheduleId,
  days,
  shifts,
  people,
  marked,
  gap,
}: {
  scheduleId: string;
  days: readonly string[];
  /** The shifts of these days, in the schedule's own order. */
  shifts: readonly Assignment[];
  people: readonly MiniBoardPerson[];
  marked: ReadonlySet<string>;
  gap: { readonly personId: string | null; readonly date: string } | null;
}) {
  const open = shifts.filter(isOpen);
  const cell = (
    row: string | null,
    date: string,
    onDay: readonly Assignment[],
  ) => {
    const emptied = gap?.date === date && gap.personId === row;
    const classes = [
      isWeekendOperationalDate(date) && !onDay.length ? "is-weekend" : "",
      emptied ? "is-gap" : "",
    ];
    return (
      <td key={date} className={classes.filter(Boolean).join(" ") || undefined}>
        {onDay.length > 0 && (
          <Cards scheduleId={scheduleId} shifts={onDay} marked={marked} />
        )}
        {emptied && <span className="visually-hidden">The shift was here</span>}
      </td>
    );
  };
  return (
    <table className="mini-board">
      <caption className="visually-hidden">
        {dayText(days[0]!)} to {dayText(days.at(-1)!)}, the shifts around this
        change
      </caption>
      <thead>
        <tr>
          <td className="mini-names" />
          {days.map((date) => {
            const [weekday, , day] = dayText(date).split(" ");
            return (
              <th key={date} scope="col" aria-label={dayText(date)}>
                {weekday} <b>{day}</b>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        <tr className="mini-open">
          <th scope="row">
            Open shifts <span className="mini-count">{open.length}</span>
          </th>
          {days.map((date) =>
            cell(
              null,
              date,
              open.filter((shift) => shift.schedule_date === date),
            ),
          )}
        </tr>
        {people.map((person) => (
          <tr key={person.id}>
            <th scope="row">{person.name}</th>
            {days.map((date) =>
              cell(
                person.id,
                date,
                shifts.filter(
                  (shift) =>
                    !isOpen(shift) &&
                    shift.assigned_employee_id === person.id &&
                    shift.schedule_date === date,
                ),
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
