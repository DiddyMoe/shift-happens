import {
  lazy,
  Suspense,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { AssignmentIndex } from "../lib/board";
import { employmentLabels, type EmploymentType } from "../lib/employees";
import {
  fairnessHeading,
  fairnessTable,
  sortFairness,
  type FairnessColumn,
  type FairnessDay,
  type FairnessPerson,
} from "../lib/fairnessTable";
import { moveDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import type { Assignment } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { TIMES_OF_DAY, timeOfDayClass, timeOfDayTitle } from "../lib/timeOfDay";
import { FairnessTableRow } from "./FairnessTableRow";
import { useAvailabilityOverlay } from "./useAvailabilityOverlay";

const FairnessHistory = lazy(() =>
  import("./FairnessHistory").then((m) => ({ default: m.FairnessHistory })),
);

const none: readonly Assignment[] = [];

type Group = "all" | EmploymentType;

const groupOrder: readonly EmploymentType[] = ["full_time", "part_time", "prn"];

/** For one week, two weeks and so on. */
const periodTitles = [
  "The week",
  "The two weeks",
  "The three weeks",
  "The four weeks",
  "The five weeks",
  "The six weeks",
];

// The largest count first; people furthest below their minimum or preference
// first.
const startsAscending: Record<FairnessColumn, boolean> = {
  name: true,
  hours: true,
  weekends: false,
  evenings: false,
  nights: false,
  preferred: true,
};

const columnHelp: Record<FairnessColumn, string> = {
  name: "Choose a column heading to compare people.",
  hours:
    "Paid hours on these dates, next to the same share of each person’s minimum.",
  weekends:
    "Shifts on a Saturday or Sunday. A dash means the person does not work weekends.",
  evenings:
    "Evening shifts on these dates. A dash means the person does not work evenings.",
  nights:
    "Night shifts on these dates. A dash means the person does not work nights.",
  preferred:
    "Shifts at the time of day the person prefers. A dash means there is nothing to compare.",
};

function datesBetween(first: string, last: string) {
  const dates: string[] = [];
  for (
    let date = first;
    date && date <= last && dates.length < 370;
    date = moveDate(date, 1)
  )
    dates.push(date);
  return dates;
}

export function FairnessView({
  roster,
  neighborShifts = none,
  policy,
  startDate,
  endDate,
  weeks,
  firstDate = startDate,
  lastDate = endDate,
  filterText,
  onFilterChange,
  filterInputRef,
  matchingStaff,
  onSelectStaff,
}: {
  roster: AssignmentIndex;
  /** Shifts of the schedules before and after this one. */
  neighborShifts?: readonly Assignment[] | undefined;
  policy: SchedulingPolicy;
  startDate: string;
  endDate: string;
  /** The chosen length. Fewer weeks are shown when there are not that many. */
  weeks?: PeriodWeeks | undefined;
  /** The dates shown and counted; the whole schedule when left out. */
  firstDate?: string | undefined;
  lastDate?: string | undefined;
  filterText: string;
  onFilterChange?: ((text: string) => void) | undefined;
  filterInputRef?: RefObject<HTMLInputElement | null> | undefined;
  matchingStaff: ReadonlySet<string> | null;
  onSelectStaff: (person: FairnessPerson) => void;
}) {
  const [history, setHistory] = useState<"history" | "coverage" | null>(null);
  const [column, setColumn] = useState<FairnessColumn>("weekends");
  const [ascending, setAscending] = useState(startsAscending.weekends);
  const [group, setGroup] = useState<Group>("all");
  // Takes the focus from buttons that go away when pressed. In the filter box,
  // one-key shortcuts would be typed instead.
  const everyone = useRef<HTMLButtonElement>(null);

  const dates = useMemo(
    () => datesBetween(firstDate, lastDate),
    [firstDate, lastDate],
  );
  const table = useMemo(
    () =>
      fairnessTable(roster, neighborShifts, policy, dates, startDate, endDate),
    [roster, neighborShifts, policy, dates, startDate, endDate],
  );
  const overlay = useAvailabilityOverlay(true, dates);
  const timeOff = useMemo(() => {
    const days = new Set<string>();
    for (const [key, ghost] of overlay.ghostMap)
      if (ghost.kind === "pto-approved") days.add(key);
    return days;
  }, [overlay.ghostMap]);
  const strip = useMemo(() => {
    const rows: FairnessDay[][] = [];
    for (let i = 0; i < table.days.length; i += 7)
      rows.push(table.days.slice(i, i + 7));
    return rows;
  }, [table.days]);

  const query = filterText.trim().toLowerCase();
  const people = useMemo(
    () =>
      sortFairness(
        table.people.filter(
          (p) =>
            (group === "all" || p.employmentType === group) &&
            (!query ||
              matchingStaff?.has(p.employeeId) ||
              p.displayName.toLowerCase().includes(query)),
        ),
        column,
        ascending,
      ),
    [table.people, group, query, matchingStaff, column, ascending],
  );
  const heading = useMemo(
    () => fairnessHeading(people, column, table.people),
    [people, column, table.people],
  );

  const groups = groupOrder
    .map((type) => ({
      type,
      count: table.people.filter((p) => p.employmentType === type).length,
    }))
    .filter((g) => g.count > 0);

  function sortBy(next: FairnessColumn) {
    setAscending(next === column ? !ascending : startsAscending[next]);
    setColumn(next);
  }

  function header(id: FairnessColumn, label: string, sub?: string) {
    const active = column === id;
    return (
      <th
        scope="col"
        className={active ? "is-on" : undefined}
        aria-sort={active ? (ascending ? "ascending" : "descending") : "none"}
      >
        <button type="button" title={columnHelp[id]} onClick={() => sortBy(id)}>
          <span>
            {label}
            <span aria-hidden="true" className="fairness-caret">
              {active ? (ascending ? "↑" : "↓") : ""}
            </span>
          </span>
          {sub && <small>{sub}</small>}
        </button>
      </th>
    );
  }

  return (
    // Six weeks have the smallest cells; longer schedules use them too.
    <div className="fairness-view" data-weeks={Math.min(strip.length, 6)}>
      {history && (
        <Suspense fallback={<p className="status-line">Loading history…</p>}>
          <FairnessHistory
            mode={history}
            initialEnd={endDate}
            onClose={() => setHistory(null)}
          />
        </Suspense>
      )}
      <h2 className="fairness-heading" role="status">
        {heading}
      </h2>
      <div className="fairness-tools">
        <p>
          {columnHelp[column]}
          {table.days.some((d) => !d.counted) &&
            " Days without a schedule are not counted."}
        </p>
        {onFilterChange && (
          <input
            ref={filterInputRef}
            type="search"
            className="board-filter-input"
            aria-label="Filter by name"
            placeholder="Filter by name (/)"
            value={filterText}
            onChange={(e) => onFilterChange(e.target.value)}
          />
        )}
        <div className="segmented" role="group" aria-label="Who is shown">
          <button
            ref={everyone}
            type="button"
            aria-pressed={group === "all"}
            onClick={() => setGroup("all")}
          >
            All {table.people.length}
          </button>
          {groups.map(({ type, count }) => (
            <button
              key={type}
              type="button"
              aria-pressed={group === type}
              onClick={() => setGroup(type)}
            >
              {employmentLabels[type]} {count}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setHistory("history")}
        >
          Fairness history…
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setHistory("coverage")}
        >
          Coverage history…
        </button>
      </div>
      {overlay.error && (
        <p className="notice notice-warn">
          Time off could not be loaded, so days off are not marked.{" "}
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              overlay.reload();
              everyone.current?.focus();
            }}
          >
            Try again
          </button>
        </p>
      )}
      <div className="fairness-table-wrap">
        <table className="fairness-table">
          <caption className="visually-hidden">
            Shifts, hours, weekends, evenings, nights and preferred time of day
            for each person
          </caption>
          <thead>
            <tr>
              {header("name", "Name")}
              <th scope="col" className="fairness-strip-head">
                <span>
                  {(weeks && periodTitles[strip.length - 1]) ??
                    "The whole schedule"}
                </span>
                <small>
                  {TIMES_OF_DAY.map((time) => (
                    <span key={time}>
                      <i className={timeOfDayClass[time]} />
                      {timeOfDayTitle[time]}
                    </span>
                  ))}
                  <span>
                    <i className="hatch-off" />
                    Off
                  </span>
                </small>
              </th>
              {header("hours", "Hours", "of the minimum")}
              {header(
                "weekends",
                "Weekend shifts",
                plural(table.weekendDays, "weekend day"),
              )}
              {header(
                "evenings",
                "Evenings",
                table.eveningStarts ? `start ${table.eveningStarts}` : "none",
              )}
              {header(
                "nights",
                "Nights",
                `${plural(table.nightStaff, "person", "people")} can`,
              )}
              {header("preferred", "Preferred", "time of day")}
            </tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <FairnessTableRow
                key={person.employeeId}
                person={person}
                weeks={strip}
                timeOff={timeOff}
                column={column}
                onSelect={onSelectStaff}
              />
            ))}
            {people.length === 0 && (
              <tr className="is-empty">
                <td colSpan={7}>
                  {table.people.length
                    ? "Nobody matches the name and group you chose. "
                    : "There are no active staff yet."}
                  {table.people.length > 0 && (
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => {
                        onFilterChange?.("");
                        setGroup("all");
                        everyone.current?.focus();
                      }}
                    >
                      Show everyone
                    </button>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
