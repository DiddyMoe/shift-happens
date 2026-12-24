import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { PeopleTabs } from "../components/PeopleTabs";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useAnnouncement } from "../lib/announce";
import { listEmployees, type Employee } from "../lib/employees";
import { moveDate, parseLocalDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import { isActive } from "../lib/records";
import { staffLabels, staffSearchIndex } from "../lib/staffLabels";
import { Popover } from "../Popover";
import { LoadError } from "../RecordControls";
import { EntryList, type ListChoices } from "./EntryList";
import type { CalendarTarget } from "./TimeOffCalendar";
import { TimeOffView } from "./TimeOffView";
import {
  daysFrom,
  introText,
  scheduleByDate,
  weekWindow,
} from "./timeOffWeeks";
import { useHome } from "./useTimeOffData";

type RowFilter = "all" | "night" | "weekend";
const rowFilters: readonly (readonly [RowFilter, string])[] = [
  ["all", "Everyone"],
  ["night", "Can work nights"],
  ["weekend", "Can work weekends"],
];
const passes = (employee: Employee, filter: RowFilter) =>
  filter === "all" ||
  (filter === "night"
    ? employee.can_work_night_shift
    : employee.can_work_weekends);

export function AvailabilityPto() {
  const [searchParams, setSearchParams] = useSearchParams();
  const employeeId = searchParams.get("employee") || null;
  function chooseEmployee(id: string | null) {
    if (id === employeeId) return;
    const next = new URLSearchParams(searchParams);
    if (id) next.set("employee", id);
    else next.delete("employee");
    setSearchParams(next, { replace: true });
  }
  const employees = useCommandQuery("employees", () =>
    listEmployees("all", null, "", { omit_notes: true }),
  );
  // An employee saved elsewhere shows here with its current name and status.
  useOtherScreenChanges(employees.reload);
  const heading = useRef<HTMLHeadingElement>(null);
  const today = useLocalToday();
  const {
    home,
    schedules,
    schedulesKnown,
    error: homeError,
    reload,
  } = useHome(today);

  const [mode, setMode] = useState<"calendar" | "list">("calendar");
  // Null follows the schedule the manager is working on.
  const [date, setDate] = useState<string | null>(null);
  const [weeks, setWeeks] = useState<PeriodWeeks | null>(null);
  const [link, setLink] = useState<CalendarTarget | null>(null);
  const [staffSearch, setStaffSearch] = useState("");
  const [rowFilter, setRowFilter] = useState<RowFilter>("all");
  const [activeOnly, setActiveOnly] = useState(true);
  const [choices, setChoices] = useState<ListChoices>({
    criteria: { filter: "current", start_date: null, end_date: null },
    kind: "pto",
    type: "available",
  });

  // The Inbox links to a request's first day. The page may already be open.
  const linkedStart = searchParams.get("start");
  const [followedStart, setFollowedStart] = useState<string | null>(null);
  if (linkedStart !== followedStart) {
    setFollowedStart(linkedStart);
    if (linkedStart !== null && parseLocalDate(linkedStart).ok) {
      setMode("calendar");
      setDate(linkedStart);
      setStaffSearch("");
      setRowFilter("all");
      setLink(employeeId ? { employeeId, date: linkedStart } : null);
    }
  }
  // Removed once read, so the same link works again and the address doesn't
  // bring back an old date.
  useEffect(() => {
    if (linkedStart === null) return;
    const next = new URLSearchParams(searchParams);
    next.delete("start");
    setSearchParams(next, { replace: true });
  }, [linkedStart, searchParams, setSearchParams]);

  const list = useMemo(
    () => (employees.data ? staffLabels(employees.data).employees() : null),
    [employees.data],
  );
  const loadingText = employees.error
    ? ""
    : list === null
      ? "Loading employees…"
      : !schedulesKnown && !homeError
        ? "Loading the schedule…"
        : "";
  useAnnouncement(loadingText);
  const chosen =
    employeeId === null ? null : list?.find((e) => e.id === employeeId);
  const findStaff = useMemo(() => staffSearchIndex(list ?? []), [list]);
  const visibleStaff = useMemo(
    () =>
      // The chosen person stays, so neither a search nor a filter hides them.
      findStaff(staffSearch).filter(
        (e) =>
          e === chosen ||
          ((!activeOnly || isActive(e)) &&
            (mode === "list" || passes(e, rowFilter))),
      ),
    [findStaff, staffSearch, activeOnly, rowFilter, mode, chosen],
  );
  const rows = useMemo(
    () =>
      chosen && !visibleStaff.includes(chosen)
        ? [chosen, ...visibleStaff]
        : visibleStaff,
    [chosen, visibleStaff],
  );

  const view = useMemo(
    () => home && weekWindow(home, date ?? home.opensOn, weeks ?? home.weeks),
    [home, date, weeks],
  );
  const days = useMemo(
    () => (view ? daysFrom(view.start, view.weeks * 7) : []),
    [view],
  );
  const intro = useMemo(
    () =>
      home
        ? introText(
            home,
            days,
            schedulesKnown
              ? scheduleByDate(
                  days.map((day) => day.date),
                  schedules,
                  home.schedule,
                )
              : null,
            today,
          )
        : "",
    [home, days, schedules, schedulesKnown, today],
  );
  const first = days[0]?.date ?? "";
  const last = days.at(-1)?.date ?? "";
  const atHome =
    !home ||
    (home.schedule
      ? first <= home.schedule.end_date && last >= home.schedule.start_date
      : first <= today && last >= today);

  const resetRows = useCallback(() => {
    setStaffSearch("");
    setRowFilter("all");
  }, []);
  const filtered = rowFilter !== "all" || !activeOnly;
  const nobody = list?.length === 0;

  return (
    <section
      className={`page time-off${mode === "calendar" ? " is-calendar" : ""}`}
      aria-labelledby="page-title"
    >
      <PeopleTabs />
      <header className="view-head">
        <div>
          <h1 id="page-title" ref={heading} tabIndex={-1}>
            Time off
          </h1>
          <p>
            {nobody
              ? "Who is away, and who has asked to be."
              : mode === "list"
                ? "Every entry on record: time off, days people cannot work and extra days they can."
                : intro || "\u00a0"}
            {!nobody && mode === "calendar" && !atHome && (
              <>
                {" "}
                <button
                  type="button"
                  className="off-back"
                  onClick={() => {
                    setDate(null);
                    heading.current?.focus();
                  }}
                >
                  {home?.schedule ? "Back to the schedule" : "Back to today"}
                </button>
              </>
            )}
          </p>
        </div>
        <div className="push off-tools">
          {mode === "calendar" && list && list.length > 0 && (
            <>
              {chosen && (
                <button
                  type="button"
                  className="btn btn-quiet off-chosen"
                  aria-label={`Stop highlighting ${chosen.display_name}`}
                  title="Stop highlighting"
                  onClick={() => {
                    setLink(null);
                    chooseEmployee(null);
                    heading.current?.focus();
                  }}
                >
                  {chosen.display_name} ✕
                </button>
              )}
              <GoToDate onGo={setDate} />
              <Popover
                label={filtered ? "Filter, on" : "Filter"}
                className={`btn${filtered ? " is-on" : ""}`}
                panelLabel="Which people to show"
                panelClassName="off-filter"
              >
                <fieldset>
                  <legend>Show</legend>
                  {rowFilters.map(([value, text]) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name="off-rows"
                        checked={rowFilter === value}
                        onChange={() => setRowFilter(value)}
                      />
                      {text}
                    </label>
                  ))}
                </fieldset>
                <label>
                  <input
                    type="checkbox"
                    checked={!activeOnly}
                    onChange={(event) => setActiveOnly(!event.target.checked)}
                  />
                  Also people who are not active
                </label>
              </Popover>
            </>
          )}
          {!nobody && (
            <div className="segmented" role="group" aria-label="View">
              <button
                type="button"
                aria-pressed={mode === "calendar"}
                onClick={() => setMode("calendar")}
              >
                Calendar
              </button>
              <button
                type="button"
                aria-pressed={mode === "list"}
                onClick={() => {
                  // The calendar does not go back to an old link afterwards.
                  setLink(null);
                  setMode("list");
                }}
              >
                List
              </button>
            </div>
          )}
        </div>
      </header>

      {employees.error && (
        <LoadError
          message={`The staff list couldn’t be loaded. ${employees.error}`}
          onRetry={employees.reload}
        />
      )}
      {homeError && mode === "calendar" && (
        <LoadError
          message={`The schedules couldn’t be loaded. ${homeError}`}
          onRetry={reload}
        />
      )}
      {loadingText && <p className="status-line">{loadingText}</p>}
      {nobody && (
        <div className="empty">
          <h2>No staff yet</h2>
          <p>Add your staff first. Then their time off goes here.</p>
          <Link className="btn btn-primary" to="/employees">
            Go to Staff
          </Link>
        </div>
      )}
      {list &&
        !nobody &&
        (mode === "list" ? (
          <EntryList
            employees={list}
            chosen={chosen}
            employeeId={employeeId}
            chooseEmployee={chooseEmployee}
            visibleStaff={rows}
            staffSearch={staffSearch}
            setStaffSearch={setStaffSearch}
            activeOnly={activeOnly}
            setActiveOnly={setActiveOnly}
            choices={choices}
            setChoices={setChoices}
          />
        ) : (
          home &&
          view && (
            <TimeOffView
              today={today}
              home={home}
              schedules={schedules}
              schedulesKnown={schedulesKnown}
              view={view}
              staff={list}
              visible={rows}
              highlightedId={chosen?.id ?? null}
              link={link}
              search={staffSearch}
              onSearch={setStaffSearch}
              onWeeks={setWeeks}
              onWeek={(start) => {
                // A tile of a long view opens that one week.
                if (view.weeks > 2) setWeeks(1);
                setDate(start);
              }}
              onPage={(direction) =>
                setDate(
                  moveDate(date ?? home.opensOn, direction * view.step * 7) ||
                    date,
                )
              }
              onShow={(employee, start) => {
                if (!rows.some((e) => e.id === employee)) resetRows();
                if (start) setDate(start);
              }}
              onShowAll={() => {
                resetRows();
                if (!list.some(isActive)) setActiveOnly(false);
              }}
            />
          )
        ))}
    </section>
  );
}

/** Years outside this range are a year still being typed. */
const EARLIEST = "2000-01-01";
const LATEST = "2100-12-31";

function GoToDate({ onGo }: { onGo: (date: string) => void }) {
  const [typed, setTyped] = useState("");
  return (
    <label className="off-go">
      Go to
      <input
        type="date"
        min={EARLIEST}
        max={LATEST}
        value={typed}
        onChange={(event) => {
          const { value } = event.target;
          setTyped(value);
          if (value >= EARLIEST && value <= LATEST) onGo(value);
        }}
        onBlur={() => setTyped("")}
      />
    </label>
  );
}
