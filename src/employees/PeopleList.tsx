import { memo, useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { formatHours, hoursText } from "../lib/duration";
import type { Employee } from "../lib/employees";
import { isActive } from "../lib/records";
import type { Schedule } from "../lib/schedules";
import { minimumForSchedule } from "./personRules";
import { typeAndMinimum } from "./sentences";

const times = [
  ["can_work_day_shift", "D", "day", "tod-day"],
  ["can_work_evening_shift", "E", "evening", "tod-evening"],
  ["can_work_night_shift", "N", "night", "tod-night"],
] as const;

/**
 * Everyone, one button per person. Tab reaches the list once and the arrow
 * keys move through it, so the open sheet is one Tab away.
 */
export function PeopleList({
  people,
  label,
  selectedId,
  schedule,
  span,
  minutes,
  disabled,
  onChoose,
}: {
  people: readonly Employee[];
  label: (id: string, display: string) => string;
  selectedId: string | null;
  schedule: Schedule | null;
  /** The schedule's dates, for the hours column. */
  span: string;
  /** Paid minutes by person in the schedule. Null while they are not known. */
  minutes: Readonly<Record<string, number>> | null;
  disabled: boolean;
  /** Must be stable, so moving through the list draws two rows. */
  onChoose: (person: Employee) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const start = useMemo(
    () =>
      people.some((person) => person.id === selectedId)
        ? selectedId
        : (people[0]?.id ?? null),
    [people, selectedId],
  );
  // A link or a new person can be far down the list.
  useEffect(() => {
    list.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest" });
  }, [start]);

  function move(event: KeyboardEvent<HTMLUListElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const rows = [
      ...event.currentTarget.querySelectorAll<HTMLElement>("button"),
    ];
    const at = rows.findIndex((row) => row === document.activeElement);
    if (at < 0) return;
    const next = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: rows.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    rows[Math.min(rows.length - 1, Math.max(0, next))]?.focus();
  }

  return (
    <div className="people-table">
      <div className="people-columns" aria-hidden="true">
        <span>Name</span>
        <span>Can work</span>
        <span>{span}</span>
      </div>
      <ul ref={list} aria-label="People" onKeyDown={move}>
        {people.map((person) => (
          <Row
            key={person.id}
            person={person}
            name={label(person.id, person.display_name)}
            selected={person.id === selectedId}
            tabStop={person.id === start}
            schedule={schedule}
            minutes={minutes ? (minutes[person.id] ?? 0) : null}
            disabled={disabled}
            onChoose={onChoose}
          />
        ))}
      </ul>
    </div>
  );
}

const Row = memo(function Row({
  person,
  name,
  selected,
  tabStop,
  schedule,
  minutes,
  disabled,
  onChoose,
}: {
  person: Employee;
  name: string;
  selected: boolean;
  tabStop: boolean;
  schedule: Schedule | null;
  minutes: number | null;
  disabled: boolean;
  onChoose: (person: Employee) => void;
}) {
  const can = times.filter(([key]) => person[key]).map(([, , word]) => word);
  return (
    <li>
      <button
        type="button"
        className="people-row"
        data-employee={person.id}
        aria-current={selected || undefined}
        tabIndex={tabStop ? 0 : -1}
        disabled={disabled}
        onClick={() => onChoose(person)}
      >
        <span className="people-name">
          <b>{name}</b>
          <small>
            {typeAndMinimum(person)}
            <RecordStatusTag record={person} />
          </small>
        </span>
        <span className="people-can">
          <span className="visually-hidden">
            {can.length ? `Can work ${can.join(", ")}` : "No shifts yet"}
            {person.can_work_ortho_or ? ", ORTHO & OR" : ""}
          </span>
          {times.map(([key, letter, , tod]) => (
            <i
              key={key}
              aria-hidden="true"
              className={person[key] ? tod : undefined}
            >
              {person[key] ? letter : ""}
            </i>
          ))}
          {person.can_work_ortho_or && (
            <i aria-hidden="true" className="is-or">
              OR
            </i>
          )}
        </span>
        <span className="people-hours">
          {schedule && minutes !== null && (
            <Hours person={person} schedule={schedule} minutes={minutes} />
          )}
        </span>
      </button>
    </li>
  );
});

function Hours({
  person,
  schedule,
  minutes,
}: {
  person: Employee;
  schedule: Schedule;
  minutes: number;
}) {
  const minimum = isActive(person)
    ? minimumForSchedule(person, schedule)
    : null;
  if (minimum === null || "shifts" in minimum)
    return minutes > 0 || isActive(person) ? (
      <>
        <b>{hoursText(minutes)}</b> h
      </>
    ) : null;
  const short = minutes < minimum.minutes;
  return (
    <>
      <b className={short ? "is-short" : undefined}>{hoursText(minutes)}</b> of{" "}
      {formatHours(minimum.minutes)}
      {short && <span className="visually-hidden">, below the minimum</span>}
    </>
  );
}
