import { useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  boardShiftClock,
  employeeLabel,
  positionLabel,
  type AssignmentIndex,
} from "../lib/board";
import { dayTitle } from "../lib/handoffWeeks";
import { moveDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import { nextWorkingDays, personName, type WorkingDay } from "./absence";
import { TimeOffLink } from "./TimeOffLink";

/** More people than this and the search needs another letter. */
const MOST_PEOPLE = 8;
const FEW_SHIFTS = 6;

function ShiftCard({
  shift,
  withDay = false,
  onPick,
}: {
  shift: Assignment;
  /** Under a name, the date says more than the name again. */
  withDay?: boolean;
  onPick: (shift: Assignment) => void;
}) {
  return (
    <button
      type="button"
      className={`tod-card co-card ${timeOfDayClass[timeOfDayOf(shift)]}`}
      data-shift={shift.id}
      onClick={() => onPick(shift)}
    >
      <b>{withDay ? dayTitle(shift.schedule_date) : employeeLabel(shift)}</b>
      <small>
        {positionLabel(shift)} {boardShiftClock(shift)}
      </small>
    </button>
  );
}

/** The start of a call-off: one click on the shift someone cannot work. */
export function WhoIsOut({
  headline,
  roster,
  now,
  notice,
  onPick,
  onClose,
}: {
  headline: Ref<HTMLHeadingElement>;
  roster: AssignmentIndex;
  now: string;
  notice: ReactNode;
  onPick: (shift: Assignment) => void;
  onClose: () => void;
}) {
  const { rows, byPerson, findRosterIds } = roster;
  const [search, setSearch] = useState("");
  const [pickedDate, setPickedDate] = useState("");
  const [allOf, setAllOf] = useState<string | null>(null);
  const view = useRef<HTMLElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const today = now.slice(0, 10);
  const days = useMemo(() => nextWorkingDays(rows, now), [rows, now]);
  const pickedShifts = useMemo(
    () =>
      pickedDate
        ? rows.filter(
            (r) =>
              r.schedule_date === pickedDate &&
              !r.open_shift &&
              r.assigned_employee_id,
          )
        : [],
    [rows, pickedDate],
  );
  const dateBounds = useMemo(() => {
    if (!rows.length) return { min: undefined, max: undefined };
    return { min: rows[0]!.schedule_date, max: rows.at(-1)!.schedule_date };
  }, [rows]);
  const found = useMemo(() => {
    const ids = findRosterIds(search);
    return ids && [...ids];
  }, [findRosterIds, search]);

  function dayName({ date, running }: WorkingDay) {
    const day = dayTitle(date);
    if (running) return `${day}, still working`;
    if (date === today) return `Today, ${day}`;
    return date === moveDate(today, 1) ? `Tomorrow, ${day}` : day;
  }
  /** The button goes away, so the first shift it adds takes the focus. */
  function showAll(
    id: string,
    all: readonly Assignment[],
    shifts: readonly Assignment[],
  ) {
    const first = all.find((shift) => !shifts.includes(shift));
    setAllOf(id);
    if (first)
      focusAfterRender(
        () =>
          view.current?.querySelector<HTMLElement>(
            `[data-shift="${CSS.escape(first.id)}"]`,
          ),
        true,
      );
  }

  return (
    <section ref={view} className="co-start">
      <header>
        <div>
          <h2 ref={headline} tabIndex={-1}>
            Who is out?
          </h2>
          <p>Pick the shift they cannot work.</p>
        </div>
        <button
          type="button"
          className="btn btn-quiet"
          aria-label="Close the call-off"
          title="Close"
          onClick={onClose}
        >
          ✕
        </button>
      </header>
      {notice}
      {byPerson.size === 0 ? (
        <p className="muted">This schedule has no assigned shifts.</p>
      ) : (
        <>
          <div className="co-start-tools">
            <input
              type="search"
              placeholder="Find anyone by name"
              aria-label="Find who is out"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setAllOf(null);
              }}
              onKeyDown={(e) => {
                if (e.key !== "Escape" || !search) return;
                e.preventDefault();
                setSearch("");
              }}
            />
            <label className="co-date-jump">
              <span>Jump to date</span>
              <input
                type="date"
                min={dateBounds.min}
                max={dateBounds.max}
                value={pickedDate}
                onChange={(e) => setPickedDate(e.target.value)}
              />
            </label>
            {pickedDate && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => setPickedDate("")}
              >
                Show upcoming
              </button>
            )}
          </div>
          {pickedDate && !found ? (
            <section>
              <h3>{dayTitle(pickedDate)}</h3>
              {pickedShifts.length > 0 ? (
                <div className="co-cards">
                  {pickedShifts.map((shift) => (
                    <ShiftCard key={shift.id} shift={shift} onPick={onPick} />
                  ))}
                </div>
              ) : (
                <p className="muted">No assigned shifts on this date.</p>
              )}
            </section>
          ) : !found ? (
            days.map((day) => (
              <section key={`${day.date}${day.running ? " running" : ""}`}>
                <h3>{dayName(day)}</h3>
                <div className="co-cards">
                  {day.shifts.map((shift) => (
                    <ShiftCard key={shift.id} shift={shift} onPick={onPick} />
                  ))}
                </div>
              </section>
            ))
          ) : (
            <>
              {!found.length && (
                <p className="muted">Nobody matches this search.</p>
              )}
              {found.slice(0, MOST_PEOPLE).map((id) => {
                const all = byPerson.get(id) ?? [];
                const ahead = all.filter((a) => a.actual_end_datetime > now);
                const first = ahead.length ? ahead : all.slice(-FEW_SHIFTS);
                const shifts = allOf === id ? all : first.slice(0, FEW_SHIFTS);
                return (
                  <section key={id}>
                    <h3>{personName(roster, id)}</h3>
                    {all.length ? (
                      <div className="co-cards">
                        {shifts.map((shift) => (
                          <ShiftCard
                            key={shift.id}
                            shift={shift}
                            withDay
                            onPick={onPick}
                          />
                        ))}
                        {shifts.length < all.length && (
                          <button
                            type="button"
                            className="btn"
                            onClick={() => showAll(id, all, shifts)}
                          >
                            All {plural(all.length, "shift")}
                          </button>
                        )}
                      </div>
                    ) : (
                      <p className="muted">
                        No shifts in this schedule.{" "}
                        <TimeOffLink
                          employeeId={id}
                          name={personName(roster, id)}
                        />
                      </p>
                    )}
                  </section>
                );
              })}
              {found.length > MOST_PEOPLE && (
                <p className="muted">
                  {plural(
                    found.length - MOST_PEOPLE,
                    "more person",
                    "more people",
                  )}{" "}
                  match. Type more of the name.
                </p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
