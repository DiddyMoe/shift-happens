import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent,
  type Ref,
  type SetStateAction,
} from "react";
import { Link } from "react-router";
import { dayText, longDay, rangeText } from "../inbox/words";
import { useAnnouncement } from "../lib/announce";
import type { Entry } from "../lib/availabilityPto";
import { positionLabel } from "../lib/board";
import { shortWeekdays } from "../lib/calendar";
import type { Employee } from "../lib/employees";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import { timeOfDayClass, timeOfDayOf, TIMES_OF_DAY } from "../lib/timeOfDay";
import { useStableHandler } from "../schedule/useStableHandler";
import { entryHours, entryHoursOnDate } from "./intervalPreview";
import {
  barWord,
  entryText,
  type Bar,
  type DayPeople,
  type PersonBars,
} from "./timeOffBars";
import type { Day } from "./timeOffWeeks";
import { useTimelineKeys } from "./useTimelineKeys";

export interface CalendarDay extends Day {
  /** Weekend, first day of a week or schedule, today. */
  readonly className: string;
}

/** The days being chosen by dragging or with Shift and the arrow keys. */
export interface Selection {
  readonly employeeId: string;
  readonly anchorDate: string;
  readonly hoverDate: string;
}

/** A day to put the grid's cursor on, such as the one a link points at. */
export interface CalendarTarget {
  readonly employeeId: string;
  readonly date: string;
}

type ShiftsByDate = ReadonlyMap<string, readonly Assignment[]>;

export interface NightStaff {
  readonly total: number;
  /** Who is away, for each day on screen. */
  readonly away: readonly ReadonlySet<string>[];
}

const NO_BARS: PersonBars = { lanes: 1, bars: [] };
/** More shifts than this on one day don't fit in a cell. */
const SHIFT_MARKS = 3;

const shiftText = (shift: Assignment) =>
  `${positionLabel(shift)} ${shift.shift_start_snapshot}–${shift.shift_end_snapshot}`;

export function TimeOffCalendar({
  tableRef,
  staff,
  names,
  days,
  bars,
  people,
  night,
  shifts,
  selectedId,
  highlightedId,
  target,
  adding,
  search,
  onSearch,
  notice,
  onAdd,
  onOpen,
  onShowAll,
}: {
  tableRef: Ref<HTMLDivElement>;
  /** The rows. The totals below them always count everyone. */
  staff: readonly Employee[];
  names: ReadonlyMap<string, string>;
  days: readonly CalendarDay[];
  /** Null until the entries for these days are read. */
  bars: ReadonlyMap<string, PersonBars> | null;
  people: readonly DayPeople[] | null;
  /** Null without the entries, or when nobody works nights. */
  night: NightStaff | null;
  shifts: ReadonlyMap<string, ShiftsByDate>;
  selectedId: string | null;
  highlightedId: string | null;
  target: CalendarTarget | null;
  /** The days whose kind of entry is being asked for. */
  adding: Selection | null;
  search: string;
  onSearch: (value: string) => void;
  /** Said below the table in place of the hint, as while loading. */
  notice: string;
  onAdd: (
    employeeId: string,
    from: string,
    to: string,
    at: { x: number; y: number },
  ) => void;
  onOpen: (entry: Entry) => void;
  /** Clears the search and filter that leave no rows. */
  onShowAll: () => void;
}) {
  const searchInput = useRef<HTMLInputElement>(null);
  const [dragRange, setDragRange] = useState<Selection | null>(null);
  // Releasing outside the table must not leave the next click armed.
  useEffect(() => {
    const cancel = () => setDragRange(null);
    window.addEventListener("mouseup", cancel);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("mouseup", cancel);
      window.removeEventListener("blur", cancel);
    };
  }, []);

  const add = useCallback(
    (
      employeeId: string,
      a: string,
      b: string,
      point?: { x: number; y: number },
    ) => {
      const cell = document.activeElement?.getBoundingClientRect();
      onAdd(
        employeeId,
        a < b ? a : b,
        a < b ? b : a,
        point ?? {
          x: cell?.left ?? window.innerWidth / 2,
          y: cell ? cell.bottom + 6 : window.innerHeight / 2,
        },
      );
    },
    [onAdd],
  );
  const keys = useTimelineKeys(staff, days, add);
  const { select } = keys;
  const { employee: activeEmployee, date: activeDate } = keys.active;
  const [reached, setReached] = useState<CalendarTarget | null>(null);
  if (target !== reached) {
    setReached(target);
    if (target) select(target.employeeId, target.date);
  }
  const selection = dragRange ?? adding ?? keys.range;
  // Stable, because it reads the cursor and every row gets it.
  const open = useStableHandler((bar: Bar) => {
    const column = days.findIndex((day) => day.date === activeDate);
    // Reached from one of its days with the keyboard: stay on that day.
    if (
      activeEmployee !== bar.entry.employee_id ||
      column < bar.from ||
      column > bar.to
    )
      select(bar.entry.employee_id, days[bar.from]?.date ?? null);
    onOpen(bar.entry);
  });

  const [chosenDate, setChosenDate] = useState<string | null>(null);
  const chosen = days.findIndex((day) => day.date === chosenDate);
  const name = (id: string) => names.get(id) ?? "Employee";
  const list = (ids: readonly string[]) => ids.map(name).join(", ");
  function dayDetail(index: number) {
    const day = people?.[index];
    if (!day) return "";
    const nights = night?.away[index];
    return [
      day.off.length ? `Off: ${list(day.off)}.` : "",
      day.away.length ? `Cannot work: ${list(day.away)}.` : "",
      day.asked.length ? `Asked: ${list(day.asked)}.` : "",
      day.off.length + day.away.length + day.asked.length
        ? ""
        : "Nobody is away.",
      night && nights
        ? `Night staff here: ${night.total - nights.size} of ${night.total}${nights.size ? ` (not ${list([...nights])})` : ""}.`
        : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  const detail =
    chosen < 0 ? "" : `${dayText(days[chosen]!.date)}. ${dayDetail(chosen)}`;
  useAnnouncement(detail);
  const range = keys.range;
  const tight = days.length > 14;
  const most = Math.max(
    1,
    ...(people ?? []).map((p) => p.off.length + p.away.length + p.asked.length),
  );
  const partial = [...(bars?.values() ?? [])].some((person) =>
    person.bars.some((bar) => !bar.entry.is_full_day),
  );

  return (
    <div className="off-calendar">
      <div className="visually-hidden" aria-live="polite">
        {range &&
          `Selected ${
            range.anchorDate < range.hoverDate
              ? rangeText(range.anchorDate, range.hoverDate)
              : rangeText(range.hoverDate, range.anchorDate)
          }`}
      </div>
      <div
        ref={tableRef}
        className="off-scroll"
        role="region"
        aria-label="Time off calendar"
        data-days={days.length}
        style={
          {
            "--days": days.length,
            "--staff": Math.max(1, staff.length),
          } as CSSProperties
        }
      >
        <table
          className={`off-table${dragRange ? " is-dragging" : ""}`}
          role="grid"
          aria-label="Time off by person and day"
          aria-multiselectable="true"
          aria-describedby="off-keys"
        >
          <colgroup>
            <col className="off-name-col" />
            {days.map((day) => (
              <col key={day.date} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="off-corner">
                <input
                  ref={searchInput}
                  type="search"
                  aria-label="Find staff"
                  placeholder="Find staff"
                  value={search}
                  onChange={(event) => onSearch(event.target.value)}
                />
              </th>
              {days.map((day) => (
                <th
                  key={day.date}
                  scope="col"
                  className={day.className}
                  aria-label={longDay(day.date)}
                  title={dayText(day.date)}
                >
                  <span>
                    {tight
                      ? shortWeekdays[day.weekday]!.charAt(0)
                      : shortWeekdays[day.weekday]}
                  </span>
                  <b>{Number(day.date.slice(8))}</b>
                </th>
              ))}
            </tr>
          </thead>
          <tbody onKeyDown={keys.navigate}>
            {staff.map((person) => (
              <PersonRow
                key={person.id}
                person={person}
                days={days}
                own={bars?.get(person.id) ?? NO_BARS}
                shifts={shifts.get(person.id)}
                activeDate={
                  activeEmployee === person.id ? activeDate : undefined
                }
                selection={
                  selection?.employeeId === person.id ? selection : null
                }
                dragRange={
                  dragRange?.employeeId === person.id ? dragRange : null
                }
                selectedId={selectedId}
                highlighted={highlightedId === person.id}
                setDragRange={setDragRange}
                select={select}
                onAdd={add}
                onOpen={open}
              />
            ))}
            {staff.length === 0 && (
              <tr>
                <td colSpan={days.length + 1} className="off-no-staff">
                  No staff match.{" "}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      onShowAll();
                      // This button goes away with the filters.
                      searchInput.current?.focus();
                    }}
                  >
                    Show everyone
                  </button>
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr className="off-away-row">
              <th scope="row">Not available</th>
              {days.map((day, i) => (
                <td key={day.date} className={day.className}>
                  {people && (
                    <AwayButton
                      day={day.date}
                      people={people[i]!}
                      most={most}
                      detail={dayDetail(i)}
                      pressed={i === chosen}
                      stop={i === Math.max(0, chosen)}
                      onPress={() =>
                        setChosenDate(i === chosen ? null : day.date)
                      }
                    />
                  )}
                </td>
              ))}
            </tr>
            {night && <NightRow days={days} night={night} names={list} />}
          </tfoot>
        </table>
      </div>
      <div className="off-below">
        <p className="off-hint">
          {notice ||
            detail ||
            "Choose or drag across days to add time off. Choose a number to see who is away."}
        </p>
        <ul className="off-legend" aria-label="What the marks mean">
          <li>
            <span className="off-swatch is-off" aria-hidden="true" /> Approved
          </li>
          <li>
            <span className="off-swatch is-asked" aria-hidden="true" /> Asked
          </li>
          <li>
            <span className="off-swatch is-away" aria-hidden="true" /> Cannot
            work
          </li>
          {partial && (
            <li>
              <span className="off-swatch is-away is-part" aria-hidden="true" />{" "}
              Part of the day
            </li>
          )}
          <li>
            <span className="off-legend-shifts" aria-hidden="true">
              {TIMES_OF_DAY.map((time) => (
                <i key={time} className={timeOfDayClass[time]} />
              ))}
            </span>{" "}
            Scheduled shift
          </li>
          <li className="off-keys">
            <details>
              <summary>Keyboard</summary>
              <p id="off-keys">
                Arrow keys move between days. Shift with Left or Right chooses
                several days, and Enter adds to them. F2 goes to the entries on
                a day, Up and Down move between them, Enter opens one and Escape
                goes back. Left from the first day goes to the name, where Enter
                opens the person.
              </p>
            </details>
          </li>
        </ul>
      </div>
    </div>
  );
}

function AwayButton({
  day,
  people: { off, away, asked },
  most,
  detail,
  pressed,
  stop,
  onPress,
}: {
  day: string;
  people: DayPeople;
  /** The largest number of people on one day, which fills the row. */
  most: number;
  detail: string;
  pressed: boolean;
  /** The row's tab stop. The arrow keys reach the other days. */
  stop: boolean;
  onPress: () => void;
}) {
  const sure = off.length + away.length;
  const total = sure + asked.length;
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const buttons = [
      ...(event.currentTarget
        .closest("tr")
        ?.querySelectorAll<HTMLElement>("button") ?? []),
    ];
    const at = buttons.indexOf(event.currentTarget);
    const to =
      event.key === "ArrowLeft"
        ? at - 1
        : event.key === "ArrowRight"
          ? at + 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : null;
    if (to === null) return;
    event.preventDefault();
    const next = buttons[to];
    next?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  return (
    <button
      type="button"
      className="off-count"
      tabIndex={stop ? 0 : -1}
      aria-pressed={pressed}
      aria-label={`${longDay(day)}: ${total ? `${plural(total, "person", "people")} not available` : "nobody away"}`}
      title={detail}
      onKeyDown={onKeyDown}
      onClick={onPress}
    >
      {total > 0 && (
        <>
          <b>{total}</b>
          <span
            className="off-stack"
            style={{ "--most": most } as CSSProperties}
          >
            {asked.length > 0 && (
              <i
                className="is-asked"
                style={{ "--count": asked.length } as CSSProperties}
              />
            )}
            {sure > 0 && <i style={{ "--count": sure } as CSSProperties} />}
          </span>
        </>
      )}
    </button>
  );
}

function NightRow({
  days,
  night: { total, away },
  names,
}: {
  days: readonly CalendarDay[];
  night: NightStaff;
  names: (ids: readonly string[]) => string;
}) {
  // Six weeks leave too little room for a number per day, so equal days of a
  // week share one.
  const merge = days.length > 28;
  const runs: { index: number; span: number }[] = [];
  days.forEach((_, index) => {
    const last = runs.at(-1);
    if (
      merge &&
      last &&
      index % 7 !== 0 &&
      away[last.index]!.size === away[index]!.size
    )
      last.span++;
    else runs.push({ index, span: 1 });
  });
  return (
    <tr className="off-night-row">
      <th scope="row">Night staff here</th>
      {runs.map(({ index, span }) => {
        const gone = away[index]!;
        const missing = new Set(
          away.slice(index, index + span).flatMap((ids) => [...ids]),
        );
        const first = days[index]!;
        return (
          <td
            key={first.date}
            colSpan={span}
            className={
              span === 1
                ? first.className
                : first.className.replace("is-weekend", "")
            }
            title={`${rangeText(first.date, days[index + span - 1]!.date)}: ${total - gone.size} of ${total} night staff here${missing.size ? `. Away: ${names([...missing])}` : ""}`}
          >
            <span className={`fill-count${gone.size ? " is-short" : ""}`}>
              {total - gone.size}/{total}
            </span>
          </td>
        );
      })}
    </tr>
  );
}

// Arrow keys and dragging only change the rows with the cursor or selection.
const PersonRow = memo(function PersonRow({
  person,
  days,
  own,
  shifts,
  activeDate,
  selection,
  dragRange,
  selectedId,
  highlighted,
  setDragRange,
  select,
  onAdd,
  onOpen,
}: {
  person: Employee;
  days: readonly CalendarDay[];
  own: PersonBars;
  shifts: ShiftsByDate | undefined;
  /** The row's tab stop: a date, null for the name, or undefined. */
  activeDate: string | null | undefined;
  selection: Selection | null;
  dragRange: Selection | null;
  selectedId: string | null;
  highlighted: boolean;
  setDragRange: Dispatch<SetStateAction<Selection | null>>;
  select: (employee: string, date: string | null) => void;
  onAdd: (
    employee: string,
    from: string,
    to: string,
    point?: { x: number; y: number },
  ) => void;
  onOpen: (bar: Bar) => void;
}) {
  const [first, last] = !selection
    ? ["", ""]
    : selection.anchorDate < selection.hoverDate
      ? [selection.anchorDate, selection.hoverDate]
      : [selection.hoverDate, selection.anchorDate];
  return (
    <tr
      data-person={person.id}
      className={highlighted ? "is-highlighted" : undefined}
      style={{ "--lanes": own.lanes } as CSSProperties}
    >
      <th scope="row" title={person.display_name}>
        <Link
          to={`/employees?employee=${encodeURIComponent(person.id)}${person.archived_at ? "&show=archived" : ""}`}
          tabIndex={activeDate === null ? 0 : -1}
          onFocus={() => {
            if (activeDate !== null) select(person.id, null);
          }}
        >
          {person.display_name}
        </Link>
      </th>
      {days.map((day, column) => {
        const { date } = day;
        const chosen = date >= first && date <= last;
        const working = shifts?.get(date) ?? [];
        return (
          <td
            key={date}
            className={chosen ? `${day.className} is-chosen` : day.className}
            tabIndex={activeDate === date ? 0 : -1}
            aria-selected={chosen}
            aria-label={[
              `${person.display_name}, ${dayText(date)}`,
              ...own.bars
                .filter((bar) => bar.from <= column && column <= bar.to)
                .map(
                  ({ entry, kind }) =>
                    `${barWord({ entry, kind })}, ${entryHoursOnDate(entry, date).toLowerCase()}`,
                ),
              ...working.map((shift) => `Works ${shiftText(shift)}`),
            ].join(". ")}
            title={working.map(shiftText).join(", ") || undefined}
            onFocus={(event) => {
              if (event.target === event.currentTarget && activeDate !== date)
                select(person.id, date);
            }}
            onMouseDown={(event) => {
              if (
                event.button !== 0 ||
                (event.target as HTMLElement).closest("button")
              )
                return;
              event.preventDefault();
              event.currentTarget.focus({ preventScroll: true });
              select(person.id, date);
              setDragRange({
                employeeId: person.id,
                anchorDate: date,
                hoverDate: date,
              });
            }}
            onMouseEnter={() => {
              if (dragRange)
                setDragRange((range) => range && { ...range, hoverDate: date });
            }}
            onMouseUp={(event) => {
              if (event.button !== 0 || !dragRange) return;
              const point = { x: event.clientX, y: event.clientY + 8 };
              // Let the trailing click finish. WebView2 otherwise treats it
              // as a click outside the new dialog.
              requestAnimationFrame(() =>
                onAdd(person.id, dragRange.anchorDate, date, point),
              );
            }}
          >
            {own.bars.map((bar) =>
              bar.from === column ? (
                <EntryBar
                  key={bar.entry.id}
                  bar={bar}
                  name={person.display_name}
                  selected={bar.entry.id === selectedId}
                  onOpen={onOpen}
                />
              ) : null,
            )}
            {working.length > 0 && (
              <span className="off-shifts" aria-hidden="true">
                {working.slice(0, SHIFT_MARKS).map((shift) => (
                  <i
                    key={shift.id}
                    className={timeOfDayClass[timeOfDayOf(shift)]}
                  />
                ))}
              </span>
            )}
          </td>
        );
      })}
    </tr>
  );
});

/** Shown in place of the word on a bar too narrow for it. */
const barMark = { off: "✓", asked: "?", denied: "✕", away: "", can: "" };

function EntryBar({
  bar,
  name,
  selected,
  onOpen,
}: {
  bar: Bar;
  name: string;
  selected: boolean;
  onOpen: (bar: Bar) => void;
}) {
  const { entry, kind } = bar;
  const text = `${name}, ${entryText(entry)}`;
  return (
    <button
      type="button"
      tabIndex={-1}
      className={[
        `off-bar is-${kind}`,
        entry.is_full_day ? "" : "is-part",
        bar.startsBefore ? "is-from-before" : "",
        bar.endsAfter ? "is-until-after" : "",
        selected ? "is-marked" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={
        { "--span": bar.to - bar.from + 1, "--lane": bar.lane } as CSSProperties
      }
      data-from={bar.from}
      data-to={bar.to}
      data-entry={entry.id}
      aria-label={text}
      title={text}
      onClick={() => onOpen(bar)}
    >
      <span className="off-bar-word">{barWord(bar)}</span>
      {!entry.is_full_day && (
        <span className="off-bar-hours">
          {entryHours(entry).replace(" overnight", "")}
        </span>
      )}
      <span className="off-bar-mark">{barMark[kind]}</span>
    </button>
  );
}
