import { useMemo, useState } from "react";
import { employeeLabel, isOpen, positionLabel, shiftClock } from "./lib/board";
import type { Weekday as SettingWeekday } from "./lib/ipc";
import {
  addLocalDays,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "./lib/localDate";
import { magnetStyle } from "./lib/magnetColor";
import type { Assignment, Schedule } from "./lib/schedules";

export type BoardView = "employees" | "positions";

export function ScheduleStatusTag({ schedule }: { schedule: Schedule }) {
  if (schedule.archived_at)
    return <span className="tag tag-archived">Archived</span>;
  return schedule.status === "final" ? (
    <span className="tag tag-final">Final</span>
  ) : (
    <span className="tag tag-draft">Draft</span>
  );
}

const weekdayNumbers: Readonly<Record<SettingWeekday, number>> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};
const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const VIEW_KEY = "shifthappens.boardView";

function savedView(): BoardView {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "positions"
      ? "positions"
      : "employees";
  } catch {
    return "employees";
  }
}
function saveView(view: BoardView) {
  try {
    window.localStorage.setItem(VIEW_KEY, view);
  } catch {
    // The view choice is a convenience; the board works without storage.
  }
}

/** Today's local civil date, used only to mark the matching column. */
function localToday(): string {
  const now = new Date();
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

const sortKey = (text: string) => text.normalize("NFC").toLowerCase();

interface Row {
  key: string;
  label: string;
  open: boolean;
  order: number;
  items: Assignment[];
}

function LockIcon() {
  return (
    <svg className="icon" viewBox="0 0 12 12" aria-hidden="true">
      <rect x="2" y="5.2" width="8" height="5.8" rx="1.2" fill="currentColor" />
      <path
        d="M3.9 5.2V3.9a2.1 2.1 0 0 1 4.2 0v1.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  );
}

function NoteIcon() {
  return (
    <svg className="icon" viewBox="0 0 12 12" aria-hidden="true">
      <rect
        x="1.8"
        y="1.8"
        width="8.4"
        height="8.4"
        rx="1.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M3.6 4.5h4.8M3.6 6.8h3.4"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Magnet({
  assignment,
  view,
  selected,
  disabled,
  issueSeverity,
  onSelect,
}: {
  assignment: Assignment;
  view: BoardView;
  selected: boolean;
  disabled?: boolean | undefined;
  issueSeverity?: "error" | "warning" | undefined;
  onSelect?: ((assignment: Assignment) => void) | undefined;
}) {
  const open = isOpen(assignment);
  const hasNote = Boolean(assignment.notes?.trim());
  const title =
    view === "employees"
      ? positionLabel(assignment)
      : open
        ? "Open"
        : employeeLabel(assignment);
  const description = [
    positionLabel(assignment),
    `${assignment.shift_name_snapshot} ${shiftClock(assignment)}`,
    `${dayNames[weekdayOf(assignment.schedule_date)] ?? ""} ${assignment.schedule_date}`,
    open ? "open shift" : employeeLabel(assignment),
    assignment.locked ? "locked" : null,
    hasNote ? "has note" : null,
    issueSeverity === "error"
      ? "has error"
      : issueSeverity === "warning"
        ? "has warning"
        : null,
  ]
    .filter(Boolean)
    .join(", ");
  const content = (
    <>
      <span className="magnet-title">
        <span>{title}</span>
        <span className="magnet-badges" aria-hidden="true">
          {issueSeverity && (
            <span
              className={`magnet-issue-dot is-${issueSeverity}`}
              title={
                issueSeverity === "error" ? "Blocking error" : "Rule warning"
              }
            />
          )}
          {hasNote && <NoteIcon />}
          {assignment.locked && <LockIcon />}
        </span>
      </span>
      <span className="magnet-time">{shiftClock(assignment)}</span>
    </>
  );
  const className = `magnet${open ? " is-open" : ""}`;
  const style = open ? undefined : magnetStyle(assignment.shift_color_snapshot);
  if (!onSelect)
    return (
      <span className={className} style={style}>
        {content}
      </span>
    );
  return (
    <button
      type="button"
      className={className}
      style={style}
      aria-pressed={selected}
      aria-label={description}
      disabled={disabled}
      onClick={() => onSelect(assignment)}
    >
      {content}
    </button>
  );
}

function weekdayOf(date: string): number {
  const parsed = parseLocalDate(date);
  return parsed.ok ? localWeekday(parsed.value) : -1;
}

/**
 * The schedule as a magnetic staffing board: one week at a time, rows are
 * employees (with open shifts pinned on top whenever any exist) or positions,
 * columns are operational dates. Read-only unless `onSelect` is supplied.
 */
export function ScheduleBoard({
  assignments,
  startDate,
  endDate,
  weekStart,
  selectedId = "",
  focusDate,
  issueMap,
  onSelect,
  disabled = false,
  label,
}: {
  assignments: readonly Assignment[];
  startDate: string;
  endDate: string;
  weekStart?: SettingWeekday | null;
  selectedId?: string;
  /** A date to show first, for example a selected assignment's date. */
  focusDate?: string | null;
  /** Highest validation severity by assignment ID for subtle board badges. */
  issueMap?: ReadonlyMap<string, "error" | "warning"> | undefined;
  onSelect?: (assignment: Assignment) => void;
  disabled?: boolean;
  label: string;
}) {
  const [view, setView] = useState<BoardView>(savedView);
  const [filterText, setFilterText] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);
  const today = localToday();
  const range = useMemo(() => {
    const start = parseLocalDate(startDate);
    const end = parseLocalDate(endDate);
    if (!start.ok || !end.ok) return null;
    const first =
      weekStart === undefined || weekStart === null
        ? localWeekday(start.value)
        : weekdayNumbers[weekStart];
    // Weeks begin on the workweek start, up to six days before the schedule.
    // Near 0001-01-01 those days may not exist, so weeks are counted as
    // ordinals and only real dates are shown.
    const back = (localWeekday(start.value) - first + 7) % 7;
    const origin = localDateOrdinal(start.value) - back;
    const span = localDateOrdinal(end.value) - origin;
    if (span < 0) return null;
    return {
      origin,
      back,
      startDay: start.value,
      weeks: Math.floor(span / 7) + 1,
      start: startDate,
      end: endDate,
    };
  }, [startDate, endDate, weekStart]);

  const weekOf = (date: string | null | undefined) => {
    if (!range || !date) return null;
    const parsed = parseLocalDate(date);
    if (!parsed.ok) return null;
    const offset = localDateOrdinal(parsed.value) - range.origin;
    const week = Math.floor(offset / 7);
    return week >= 0 && week < range.weeks ? week : null;
  };
  // The shown week is remembered as a date inside it, so it stays put when the
  // saved workweek start arrives and realigns the weeks.
  const [anchor, setAnchor] = useState(() =>
    focusDate && focusDate >= startDate && focusDate <= endDate
      ? focusDate
      : today >= startDate && today <= endDate
        ? today
        : startDate,
  );
  const [followed, setFollowed] = useState(focusDate);
  if (focusDate !== followed) {
    setFollowed(focusDate);
    if (focusDate && focusDate >= startDate && focusDate <= endDate)
      setAnchor(focusDate);
  }
  const shownWeek = range
    ? Math.min(Math.max(weekOf(anchor) ?? 0, 0), range.weeks - 1)
    : 0;
  const jumpToWeek = (weekIndex: number) => {
    if (!range) return;
    const clamped = Math.min(Math.max(weekIndex, 0), range.weeks - 1);
    const value = addLocalDays(
      range.startDay,
      Math.max(clamped * 7 - range.back, 0),
    );
    if (value.ok) setAnchor(formatLocalDate(value.value));
  };
  const moveWeek = (step: number) => jumpToWeek(shownWeek + step);

  const weekOptions = useMemo(() => {
    if (!range) return [];
    const list: { index: number; label: string }[] = [];
    for (let w = 0; w < range.weeks; w += 1) {
      const firstDay = addLocalDays(range.startDay, w * 7 - range.back);
      const lastDay = addLocalDays(range.startDay, w * 7 + 6 - range.back);
      const a = firstDay.ok ? formatLocalDate(firstDay.value) : range.start;
      const b = lastDay.ok ? formatLocalDate(lastDay.value) : range.end;
      list.push({ index: w, label: `Week ${w + 1} · ${a} to ${b}` });
    }
    return list;
  }, [range]);

  const todayInRange = today >= startDate && today <= endDate;

  const days = useMemo(() => {
    if (!range) return [];
    const result: { date: string; weekday: number; inRange: boolean }[] = [];
    for (let d = 0; d < 7; d += 1) {
      const value = addLocalDays(
        range.startDay,
        shownWeek * 7 + d - range.back,
      );
      if (!value.ok) continue;
      const date = formatLocalDate(value.value);
      result.push({
        date,
        weekday: localWeekday(value.value),
        inRange: date >= range.start && date <= range.end,
      });
    }
    return result;
  }, [range, shownWeek]);

  const rows = useMemo(() => {
    const visible = new Set(days.map((d) => d.date));
    const map = new Map<string, Row>();
    const openRow: Row = {
      key: "open",
      label: "Open shifts",
      open: true,
      order: -1,
      items: [],
    };
    for (const a of assignments) {
      if (view === "employees" && isOpen(a)) {
        openRow.items.push(a);
        continue;
      }
      const key =
        view === "employees"
          ? (a.assigned_employee_id ?? "")
          : a.shift_position_id;
      const label = view === "employees" ? employeeLabel(a) : positionLabel(a);
      const row = map.get(key) ?? {
        key,
        label,
        open: false,
        order: a.coverage_sort_order_snapshot,
        items: [],
      };
      row.order = Math.min(row.order, a.coverage_sort_order_snapshot);
      row.items.push(a);
      map.set(key, row);
    }
    const sorted = [...map.values()].sort((x, y) => {
      if (view === "positions" && x.order !== y.order) return x.order - y.order;
      const a = sortKey(x.label);
      const b = sortKey(y.label);
      return a < b ? -1 : a > b ? 1 : x.key < y.key ? -1 : 1;
    });
    // Auto-hide the Open shifts row when the schedule has zero open shifts.
    const all =
      view === "employees" && openRow.items.length > 0
        ? [openRow, ...sorted]
        : sorted;
    const query = filterText.trim().toLowerCase();
    return all
      .map((row) => ({
        ...row,
        weekItems: row.items.filter((a) => visible.has(a.schedule_date)),
      }))
      .filter((row) => {
        if (hideEmpty && row.weekItems.length === 0) return false;
        if (query && !row.open && !row.label.toLowerCase().includes(query))
          return false;
        return true;
      });
  }, [assignments, view, days, filterText, hideEmpty]);

  const holidays = useMemo(() => {
    const names = new Map<string, string>();
    for (const a of assignments)
      if (a.holiday_name_snapshot && !names.has(a.schedule_date))
        names.set(a.schedule_date, a.holiday_name_snapshot);
    return names;
  }, [assignments]);

  if (!range)
    return (
      <p className="notice notice-error" role="alert">
        This schedule&rsquo;s date range could not be read.
      </p>
    );

  const first = days[0]?.date ?? "";
  const last = days.at(-1)?.date ?? "";
  const cellItems = (row: { weekItems: Assignment[] }, date: string) =>
    row.weekItems
      .filter((a) => a.schedule_date === date)
      .sort((a, b) =>
        a.actual_start_datetime !== b.actual_start_datetime
          ? a.actual_start_datetime < b.actual_start_datetime
            ? -1
            : 1
          : a.coverage_sort_order_snapshot !== b.coverage_sort_order_snapshot
            ? a.coverage_sort_order_snapshot - b.coverage_sort_order_snapshot
            : a.coverage_slot_index_snapshot - b.coverage_slot_index_snapshot,
      );
  const openThisWeek = assignments.filter(
    (a) => isOpen(a) && a.schedule_date >= first && a.schedule_date <= last,
  ).length;

  return (
    <div className="board">
      <div className="board-toolbar">
        <div className="week-pager">
          <button
            type="button"
            className="btn btn-sm"
            disabled={shownWeek === 0}
            onClick={() => moveWeek(-1)}
            aria-label="Previous week"
          >
            <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M10 3 5 8l5 5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {range.weeks > 1 ? (
            <select
              className="week-select"
              aria-label="Choose week"
              value={shownWeek}
              onChange={(e) => jumpToWeek(Number(e.target.value))}
            >
              {weekOptions.map((opt) => (
                <option key={opt.index} value={opt.index}>
                  {opt.label}
                </option>
              ))}
            </select>
          ) : (
            <p className="week-label" aria-live="polite">
              {first} to {last}
            </p>
          )}
          <button
            type="button"
            className="btn btn-sm"
            disabled={shownWeek >= range.weeks - 1}
            onClick={() => moveWeek(1)}
            aria-label="Next week"
          >
            <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="m6 3 5 5-5 5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {todayInRange && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setAnchor(today)}
            >
              Today
            </button>
          )}
        </div>

        <div className="board-controls">
          <input
            type="search"
            className="board-filter-input"
            aria-label={
              view === "employees" ? "Filter staff" : "Filter positions"
            }
            placeholder={
              view === "employees" ? "Filter staff…" : "Filter positions…"
            }
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />
          <label className="board-hide-empty">
            <input
              type="checkbox"
              checked={hideEmpty}
              onChange={(e) => setHideEmpty(e.target.checked)}
            />
            <span>Hide unscheduled</span>
          </label>
          <div className="segmented" role="group" aria-label="Board rows">
            {(
              [
                ["employees", "By staff"],
                ["positions", "By position"],
              ] as const
            ).map(([value, text]) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() => {
                  setView(value);
                  saveView(value);
                }}
              >
                {text}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="board-wrap" tabIndex={0} aria-label={label} role="region">
        <table className="board-table">
          <caption className="visually-hidden">
            {label}, {first} to {last},{" "}
            {view === "employees" ? "rows by staff" : "rows by position"}
          </caption>
          <colgroup>
            <col className="board-row-col" />
            {days.map((d) => (
              <col key={d.date} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="board-corner">
                {view === "employees" ? "Staff" : "Position"}
              </th>
              {days.map((d) => (
                <th
                  key={d.date}
                  scope="col"
                  className={[
                    d.weekday === 0 || d.weekday === 6 ? "is-weekend" : "",
                    d.date === today ? "is-today" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  aria-label={`${dayNames[d.weekday]} ${d.date}${d.date === today ? ", today" : ""}${holidays.has(d.date) ? `, ${holidays.get(d.date)}` : ""}`}
                >
                  <span className="board-day">
                    <span className="board-day-name">
                      {dayNames[d.weekday]}
                    </span>
                    <span className="board-day-num">{d.date.slice(8)}</span>
                  </span>
                  {holidays.has(d.date) && (
                    <span className="board-day-note">
                      {holidays.get(d.date)}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className={row.open ? "is-open-row" : ""}>
                <th scope="row">
                  {row.label}
                  <span className="board-row-meta">
                    {row.open
                      ? `${openThisWeek} this week`
                      : `${row.weekItems.length} ${row.weekItems.length === 1 ? "shift" : "shifts"} this week`}
                  </span>
                </th>
                {days.map((d) => {
                  const items = cellItems(row, d.date);
                  return (
                    <td
                      key={d.date}
                      className={
                        !d.inRange
                          ? "is-outside"
                          : d.weekday === 0 || d.weekday === 6
                            ? "is-weekend"
                            : undefined
                      }
                    >
                      {items.length > 0 && (
                        <div className="board-cell">
                          {items.map((a) => (
                            <Magnet
                              key={a.id}
                              assignment={a}
                              view={view}
                              selected={a.id === selectedId}
                              disabled={disabled}
                              issueSeverity={issueMap?.get(a.id)}
                              onSelect={onSelect}
                            />
                          ))}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {assignments.length === 0 ? (
        <p className="status-line">This schedule has no shifts.</p>
      ) : (
        rows.length === 0 && (
          <p className="status-line">
            No rows match your current filter. Clear the filter or show
            unscheduled rows.
          </p>
        )
      )}
    </div>
  );
}
