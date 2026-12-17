import { shortMonths, shortWeekdays } from "../lib/calendar";
import { useLocalToday } from "../hooks/useLocalToday";
import { useTimelineKeys } from "./useTimelineKeys";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { MenuChevron, Popover } from "../Popover";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import {
  availabilityLabels,
  entryData,
  loadSchedulingEntries,
  listPto,
  ptoLabels,
  updatePto,
  type AvailabilityEntry,
  type AvailabilityType,
  type Entry,
  type PtoEntry,
  type PtoStatus,
} from "../lib/availabilityPto";
import { formatHours } from "../lib/duration";
import type { Employee } from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import { localTimeMinutes, parseLocalTime } from "../lib/localTime";
import {
  addLocalDays,
  displayLocalDate,
  formatLocalDate,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { isActive } from "../lib/records";
import { LoadError, RecordFeedback } from "../RecordControls";
import {
  entryDatesInWindow,
  entryHours,
  entryHoursOnDate,
  approvedWindows,
  lastTouchedDate,
  overlappingCoworkerIds,
  overlappingCoworkers,
} from "./intervalPreview";
import { EntryEditor } from "./EntryEditor";
import { newEntry, useEntryEditor, usePtoDecision } from "./useEntryEditor";

type Selection = {
  employeeId: string;
  anchorDate: string;
  hoverDate: string;
};

type DayEntries = {
  pto: PtoEntry[];
  availability: AvailabilityEntry[];
};

/** Days the timeline shows at once; the same 1W–6W choices as the Schedule. */
export type TimelineDays = 7 | 14 | 28 | 42;

const windowChoices: readonly (readonly [TimelineDays, string])[] = [
  [7, "1W"],
  [14, "2W"],
  [28, "4W"],
  [42, "6W"],
];

const nameList = new Intl.ListFormat("en-US", { type: "conjunction" });

type QuickChoice =
  | { kind: "pto"; status: PtoStatus }
  | { kind: "availability"; entryType: AvailabilityType };

const quickChoices: readonly {
  label: string;
  className: string;
  choice: QuickChoice;
}[] = [
  {
    label: "Approved PTO",
    className: "timeline-chooser-btn is-pto-approved",
    choice: { kind: "pto", status: "approved" },
  },
  {
    label: "Requested PTO",
    className: "timeline-chooser-btn is-pto-requested",
    choice: { kind: "pto", status: "requested" },
  },
  {
    label: "Unavailable",
    className: "timeline-chooser-btn",
    choice: { kind: "availability", entryType: "unavailable" },
  },
  {
    label: "Hard block",
    className: "timeline-chooser-btn",
    choice: { kind: "availability", entryType: "hard_block" },
  },
  {
    label: "Available",
    className: "timeline-chooser-btn is-avail",
    choice: { kind: "availability", entryType: "available" },
  },
  {
    label: "Preferred",
    className: "timeline-chooser-btn is-avail",
    choice: { kind: "availability", entryType: "preferred" },
  },
];

/** A partial-day entry's length, e.g. " · 4 h"; an end at or before the
 * start runs past midnight. Entry times are canonical "HHMM". */
function partialSuffix(entry: Entry): string {
  if (entry.is_full_day || !entry.start_time || !entry.end_time) return "";
  const start = parseLocalTime(entry.start_time);
  const end = parseLocalTime(entry.end_time);
  if (!start.ok || !end.ok) return "";
  const from = localTimeMinutes(start.value);
  const to = localTimeMinutes(end.value);
  return ` · ${formatHours(to > from ? to - from : to + 1440 - from)}`;
}

/**
 * Team-wide visual Availability & PTO Timeline (Staff × Dates):
 * - Daily Out-of-Office Heat Strip highlighting multi-staff PTO clashes
 * - Inline 1-click Approve / Deny triage for Requested PTO
 * - Click-and-drag across dates to create an entry pre-filled with that span
 */
export function AvailabilityTimeline({
  start,
  setStartDate,
  horizon,
  setHorizon,
  setNewKind,
  newType,
  setNewType,
  employees: visibleStaff,
  allEmployees,
  selectedEmployeeId,
  selectedEmployeeName,
  staffSearch,
  onStaffSearchChange,
  activeOnly,
  onActiveOnlyChange,
  onClearSelectedEmployee,
}: {
  start: string | null;
  setStartDate: (date: string | null) => void;
  horizon: TimelineDays;
  setHorizon: (days: TimelineDays) => void;
  setNewKind: (kind: "availability" | "pto") => void;
  newType: AvailabilityType;
  setNewType: (value: AvailabilityType) => void;
  employees: readonly Employee[];
  allEmployees: readonly Employee[];
  selectedEmployeeId: string | null;
  selectedEmployeeName: string | null;
  staffSearch: string;
  onStaffSearchChange: (value: string) => void;
  activeOnly: boolean;
  onActiveOnlyChange: (value: boolean) => void;
  onClearSelectedEmployee: () => void;
}) {
  const today = useLocalToday();
  const startDate = start ?? today;

  // Click-and-drag cell range creation state + drag-first cursor chooser
  const [dragRange, setDragRange] = useState<Selection | null>(null);
  const [clashFilter, setClashFilter] = useState<"all" | "night" | "weekend">(
    "all",
  );
  const [triageOpen, setTriageOpen] = useState(true);
  const [spotlightRequest, setSpotlightRequest] = useState<PtoEntry | null>(
    null,
  );
  const [quickPick, setQuickPick] = useState<{
    employeeId: string;
    from: string;
    to: string;
    x: number;
    y: number;
  } | null>(null);
  const quickPickRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!quickPick) return;
    const firstBtn =
      quickPickRef.current?.querySelector<HTMLButtonElement>("button");
    firstBtn?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setQuickPick(null);
        return;
      }
      // The backdrop blocks the page, so Tab wraps inside the chooser and
      // Escape leaves it.
      if (e.key !== "Tab") return;
      const buttons = [
        ...(quickPickRef.current?.querySelectorAll("button") ?? []),
      ];
      const at = buttons.findIndex((b) => b === document.activeElement);
      if (at < 0 || at === (e.shiftKey ? 0 : buttons.length - 1)) {
        e.preventDefault();
        buttons.at(e.shiftKey ? -1 : 0)?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [quickPick]);

  const days = useMemo(() => {
    const parsed = parseLocalDate(startDate);
    if (!parsed.ok) return [];
    const list: { date: string; weekday: number }[] = [];
    for (let i = 0; i < horizon; i += 1) {
      const d = addLocalDays(parsed.value, i);
      if (!d.ok) break;
      list.push({
        date: formatLocalDate(d.value),
        weekday: localWeekday(d.value),
      });
    }
    return list;
  }, [startDate, horizon]);

  const firstDate = days[0]?.date ?? startDate;
  const lastDate = days.at(-1)?.date ?? startDate;

  const timelineQuery = useAsyncQuery(
    JSON.stringify([firstDate, lastDate, selectedEmployeeId]),
    async () => {
      // A profile only needs that employee's timeline entries. Coworkers
      // matter for approval conflicts, which are read separately below.
      const filters = {
        employee_id: selectedEmployeeId,
        filter: "active" as const,
        start_date: firstDate,
        end_date: lastDate,
      };
      const { availability, pto } = await loadSchedulingEntries(filters);
      // Approval applies to the entire request, even outside the displayed dates.
      let start: string | null = null;
      let end: string | null = null;
      for (const request of pto) {
        if (request.status !== "requested") continue;
        const last = lastTouchedDate(request);
        if (!start || request.start_date < start) start = request.start_date;
        if (!end || last > end) end = last;
      }
      let approved: readonly PtoEntry[] = [];
      if (start && end) {
        approved =
          selectedEmployeeId || start < firstDate || end > lastDate
            ? readCommandResult(
                await listPto(
                  {
                    ...filters,
                    omit_notes: true,
                    employee_id: null,
                    start_date: start,
                    end_date: end,
                  },
                  "approved",
                ),
              )
            : pto.filter((p) => p.status === "approved");
      }
      return {
        availability,
        pto,
        approved,
      };
    },
  );

  useOtherScreenChanges(timelineQuery.reload);
  const data =
    timelineQuery.stale || timelineQuery.error ? null : timelineQuery.data;
  const staffById = useMemo(
    () => new Map(allEmployees.map((e) => [e.id, e])),
    [allEmployees],
  );
  const employeeName = (id: string) =>
    staffById.get(id)?.display_name ?? "Employee";

  // A name filter changes which rows count toward the daily totals, but it
  // never changes a request's overlap with the rest of the department.
  const { requests, cells } = useMemo(() => {
    const requests: { entry: PtoEntry; overlap: number }[] = [];
    const cells = new Map<string, DayEntries>();
    if (data) {
      const datesFor = entryDatesInWindow(days.map((d) => d.date));
      const active = (id: string) => {
        const e = staffById.get(id);
        return !!e && isActive(e);
      };
      const approved = approvedWindows(data.approved, active);
      const place = (entry: Entry) => {
        const last = lastTouchedDate(entry);
        if (last < firstDate) return;
        if (
          "status" in entry &&
          entry.status === "requested" &&
          active(entry.employee_id)
        ) {
          requests.push({
            entry,
            overlap: overlappingCoworkers(entry, approved),
          });
        }
        for (const date of datesFor(entry, last)) {
          const key = date + entry.employee_id;
          const cell = cells.get(key) ?? { pto: [], availability: [] };
          if ("status" in entry) cell.pto.push(entry);
          else cell.availability.push(entry);
          cells.set(key, cell);
        }
      };
      for (const p of data.pto)
        if (p.status === "approved" || p.status === "requested") place(p);
      for (const a of data.availability) place(a);
    }
    return { requests, cells };
  }, [data, staffById, firstDate, days]);

  const filteredStaff = useMemo(() => {
    if (clashFilter === "night")
      return visibleStaff.filter((e) => e.can_work_night_shift);
    if (clashFilter === "weekend")
      return visibleStaff.filter((e) => e.can_work_weekends);
    return visibleStaff;
  }, [visibleStaff, clashFilter]);

  const { pendingPto, dailyOutCounts } = useMemo(() => {
    const visible = new Set(filteredStaff.map((e) => e.id));
    const pendingPto = requests.filter(({ entry }) =>
      visible.has(entry.employee_id),
    );
    const dailyOutCounts = new Map<
      string,
      { approved: number; requested: number; blocked: number }
    >();
    // Each visible person contributes at most once per day.
    for (const [key, cell] of cells) {
      if (!visible.has(key.slice(10))) continue;
      const date = key.slice(0, 10);
      const counts = dailyOutCounts.get(date) ?? {
        approved: 0,
        requested: 0,
        blocked: 0,
      };
      if (cell.pto.some((p) => p.status === "approved")) counts.approved++;
      else if (
        cell.availability.some(
          (a) =>
            a.entry_type === "unavailable" || a.entry_type === "hard_block",
        )
      )
        counts.blocked++;
      else if (cell.pto.length) counts.requested++;
      dailyOutCounts.set(date, counts);
    }
    return { pendingPto, dailyOutCounts };
  }, [requests, cells, filteredStaff]);

  // Approving one request can make another overlap it, so the batch holds
  // only requests that overlap neither approved PTO nor each other. Each
  // request left out keeps the coworkers it overlaps, to say why.
  const { cleanPendingPto, overlapsPending } = useMemo(() => {
    const clean = pendingPto.filter((p) => p.overlap === 0);
    const batch = approvedWindows(
      clean.map((p) => p.entry),
      () => true,
    );
    const overlapsPending = new Map<string, readonly string[]>();
    const cleanPendingPto = clean.filter((p) => {
      const ids = overlappingCoworkerIds(p.entry, batch);
      if (ids.size) overlapsPending.set(p.entry.id, [...ids]);
      return ids.size === 0;
    });
    return { cleanPendingPto, overlapsPending };
  }, [pendingPto]);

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

  function shiftWindow(deltaDays: number) {
    const moved = moveDate(startDate, deltaDays);
    if (moved) setStartDate(moved);
  }

  const editor = useEntryEditor(timelineQuery.reload);
  const { draft, open, busy, feedback, setFeedback, run } = editor;
  const originCell = useRef<HTMLTableCellElement>(null);
  const body = useRef<HTMLTableSectionElement>(null);
  // Return focus to the grid when the chooser or editor closes.
  useEffect(() => {
    if (draft || busy || timelineQuery.loading || quickPick) return;
    const cell = originCell.current;
    originCell.current = null;
    if (
      cell?.isConnected &&
      (document.activeElement === document.body ||
        document.activeElement === cell)
    ) {
      cell.focus({ preventScroll: true });
      cell.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [draft, busy, timelineQuery.loading, quickPick]);
  const rememberCell = useCallback(() => {
    originCell.current =
      document.activeElement?.closest<HTMLTableCellElement>(
        ".timeline-table td",
      ) ?? null;
  }, []);

  const openNewEntry = useCallback(
    (
      employeeId: string,
      from: string,
      to: string,
      anchorPoint?: { x: number; y: number },
    ) => {
      rememberCell();
      const [a, b] = from <= to ? [from, to] : [to, from];
      const rect = originCell.current?.getBoundingClientRect();
      const x = anchorPoint?.x ?? (rect ? rect.left : window.innerWidth / 2);
      const y =
        anchorPoint?.y ?? (rect ? rect.bottom + 6 : window.innerHeight / 2);
      setQuickPick({ employeeId, from: a, to: b, x, y });
    },
    [rememberCell],
  );

  function openChoiceFor(
    choice: QuickChoice,
    employeeId: string,
    from: string,
    to: string,
  ) {
    if (choice.kind === "pto") {
      setNewKind("pto");
      const base = newEntry("pto", newType, employeeId, from, to);
      open(null, "status" in base ? { ...base, status: choice.status } : base);
    } else {
      setNewKind("availability");
      setNewType(choice.entryType);
      open(
        null,
        newEntry("availability", choice.entryType, employeeId, from, to),
      );
    }
  }

  function chooseQuickEntry(choice: QuickChoice) {
    if (!quickPick) return;
    const { employeeId, from, to } = quickPick;
    setQuickPick(null);
    openChoiceFor(choice, employeeId, from, to);
  }

  const keys = useTimelineKeys(filteredStaff, days, openNewEntry);
  const { select } = keys;
  const selection = dragRange ?? keys.range;
  const openExisting = useCallback(
    (row: Entry, date: string, button: HTMLButtonElement) => {
      originCell.current = button.closest("td");
      select(row.employee_id, date);
      open(row, entryData(row));
    },
    [select, open],
  );

  // A decision removes its own button. Fall back to the request's first
  // visible cell if the original control is gone when the editor closes.
  function rememberRequest(entry: PtoEntry) {
    const row = filteredStaff.findIndex((e) => e.id === entry.employee_id);
    const col = days.findIndex((d) => d.date >= entry.start_date);
    if (row < 0 || col < 0) return;
    originCell.current = body.current?.rows[row]?.cells[col + 1] ?? null;
    select(entry.employee_id, days[col]!.date);
  }

  function reviewRequest(entry: PtoEntry, approve = false) {
    rememberRequest(entry);
    const data = entryData(entry);
    if (approve && "status" in data) data.status = "approved";
    open(entry, data);
  }

  const decision = usePtoDecision(run, timelineQuery.reload);
  const lastDenied = decision.last;

  function denyPto(entry: PtoEntry) {
    rememberRequest(entry);
    const name = employeeName(entry.employee_id);
    decision.decide(entry, "denied", name, `Denied PTO for ${name}.`);
  }

  return (
    <div className="timeline-section">
      <div className="timeline-toolbar">
        <div className="timeline-toolbar-group">
          <div className="week-pager">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => shiftWindow(-horizon)}
              aria-label="Previous period"
            >
              ‹
            </button>
            <span className="display timeline-range">
              {displayLocalDate(firstDate)} – {displayLocalDate(lastDate)}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => shiftWindow(horizon)}
              aria-label="Next period"
            >
              ›
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setStartDate(null)}
            >
              Today
            </button>
            <div
              className="segmented"
              role="group"
              aria-label="Timeline window"
            >
              {windowChoices.map(([days, text]) => (
                <button
                  key={days}
                  type="button"
                  aria-pressed={horizon === days}
                  onClick={() => setHorizon(days)}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          <span className="timeline-toolbar-sep" aria-hidden="true" />

          <div
            className="timeline-staff-filters"
            role="group"
            aria-label="Staff filter"
          >
            <input
              type="search"
              className="timeline-search-input"
              aria-label="Filter staff"
              placeholder="Filter staff…"
              value={staffSearch}
              onChange={(e) => onStaffSearchChange(e.target.value)}
            />
            <label className="avail-active-toggle">
              <input
                type="checkbox"
                checked={activeOnly}
                onChange={(e) => onActiveOnlyChange(e.target.checked)}
              />
              <span>Active only</span>
            </label>
            <div
              className="segmented"
              role="group"
              aria-label="Filter timeline heat strip by capability"
            >
              {(
                [
                  ["all", "All"],
                  ["night", "Nights"],
                  ["weekend", "Weekends"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={clashFilter === mode}
                  onClick={() => setClashFilter(mode)}
                >
                  {label}
                </button>
              ))}
            </div>
            {selectedEmployeeId && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-label={`${selectedEmployeeName ?? "Selected"}, show all staff`}
                onClick={onClearSelectedEmployee}
              >
                {selectedEmployeeName ?? "Selected"} ×
              </button>
            )}
          </div>
        </div>

        <div className="cluster">
          <span className="fine-print">Click or drag dates to add</span>
          {pendingPto.length > 0 && (
            <button
              type="button"
              className="pill"
              aria-pressed={triageOpen}
              onClick={() => setTriageOpen((open) => !open)}
              title="Toggle docked pending PTO approval queue"
            >
              Pending PTO ({pendingPto.length})
            </button>
          )}
          <Popover
            label={
              <>
                + New entry <MenuChevron />
              </>
            }
            ariaLabel="Add availability or PTO entry"
            className="btn btn-primary btn-sm"
            panelLabel="Choose entry type"
            disabled={busy || !visibleStaff.length}
          >
            {quickChoices.map(({ label, choice }) => (
              <button
                key={label}
                type="button"
                className="menu-item"
                onClick={() => {
                  const targetEmp =
                    visibleStaff.length === 1
                      ? (visibleStaff[0]?.id ?? "")
                      : "";
                  openChoiceFor(choice, targetEmp, firstDate, firstDate);
                }}
              >
                <span className="menu-item-label">{label}</span>
              </button>
            ))}
          </Popover>
        </div>
      </div>

      {!draft && (
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={() => {
            setFeedback(null);
            timelineQuery.reload();
          }}
          reloadLabel="Reload"
        />
      )}
      {/* The success notice above reads the decision aloud. */}
      {!draft && lastDenied && (
        <div className="timeline-undo-bar">
          <span>
            Denied PTO for <strong>{lastDenied.employeeName}</strong> (
            {displayLocalDate(lastDenied.entry.start_date)}
            {lastDenied.entry.end_date !== lastDenied.entry.start_date
              ? ` – ${displayLocalDate(lastDenied.entry.end_date)}`
              : ""}
            ).
          </span>
          <div className="cluster" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={decision.undo}
            >
              Undo deny
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={decision.dismiss}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {timelineQuery.error && (
        <LoadError
          message={timelineQuery.error}
          onRetry={timelineQuery.reload}
        />
      )}

      {timelineQuery.loading && (
        <p role="status">Loading availability and PTO…</p>
      )}
      <div className="visually-hidden" aria-live="polite">
        {keys.range &&
          `Selected ${displayLocalDate(keys.range.anchorDate)} to ${displayLocalDate(keys.range.hoverDate)}`}
      </div>
      <div
        className={`timeline-dock-layout${pendingPto.length > 0 && triageOpen ? " has-triage-dock" : ""}`}
      >
        <div
          hidden={!data}
          inert={busy || timelineQuery.loading || !data}
          className="timeline-wrap"
          role="region"
          aria-label="Team availability and PTO timeline"
        >
          <table
            className="timeline-table"
            role="grid"
            aria-label="Staff availability by date"
            aria-multiselectable="true"
            aria-describedby="timeline-keys"
            style={
              {
                "--staff-count": Math.max(1, filteredStaff.length),
                "--day-count": days.length,
              } as React.CSSProperties
            }
          >
            <colgroup>
              <col className="timeline-staff-col" />
              {days.map((d) => (
                <col key={d.date} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="timeline-corner">
                  Staff
                </th>
                {days.map((d, idx) => {
                  const month = d.date.slice(5, 7);
                  const prevMonth =
                    idx > 0 ? days[idx - 1]!.date.slice(5, 7) : "";
                  const showMonth = idx === 0 || month !== prevMonth;
                  return (
                    <th
                      key={d.date}
                      scope="col"
                      className={[
                        d.weekday === 0 || d.weekday === 6 ? "is-weekend" : "",
                        d.date === today ? "is-today" : "",
                        showMonth && idx > 0 ? "is-month-start" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      {showMonth && (
                        <span className="timeline-month-tag">
                          {shortMonths[Number(month) - 1]}
                        </span>
                      )}
                      <span className="timeline-day-wd">
                        {shortWeekdays[d.weekday]}
                      </span>
                      <span className="timeline-day-num">
                        {d.date.slice(8)}
                      </span>
                    </th>
                  );
                })}
              </tr>
              <tr className="timeline-heat-row">
                <th scope="row" className="timeline-heat-label">
                  Out of office
                </th>
                {days.map((d) => {
                  const c = dailyOutCounts.get(d.date) ?? {
                    approved: 0,
                    requested: 0,
                    blocked: 0,
                  };
                  const total = c.approved + c.requested + c.blocked;
                  const cls =
                    c.approved >= 2 || total >= 3
                      ? "is-clash"
                      : total >= 1
                        ? "is-some"
                        : "";
                  return (
                    <td
                      key={d.date}
                      className={`timeline-heat-cell ${cls}`}
                      title={`${c.approved} approved PTO, ${c.requested} requested PTO, ${c.blocked} unavailable`}
                    >
                      {total > 0 ? total : "·"}
                    </td>
                  );
                })}
              </tr>
            </thead>
            <tbody ref={body} onKeyDown={keys.navigate}>
              {data &&
                filteredStaff.map((emp) => (
                  <TimelineRow
                    key={emp.id}
                    emp={emp}
                    days={days}
                    cells={cells}
                    activeDate={
                      keys.active.employee === emp.id
                        ? keys.active.date
                        : undefined
                    }
                    selection={
                      selection?.employeeId === emp.id ? selection : null
                    }
                    dragRange={
                      dragRange?.employeeId === emp.id ? dragRange : null
                    }
                    spotlight={
                      spotlightRequest?.employee_id === emp.id
                        ? {
                            from: spotlightRequest.start_date,
                            to: spotlightRequest.end_date,
                          }
                        : null
                    }
                    setDragRange={setDragRange}
                    select={keys.select}
                    openNewEntry={openNewEntry}
                    openExisting={openExisting}
                  />
                ))}
              {filteredStaff.length === 0 && (
                <tr>
                  <td colSpan={days.length + 1} className="muted">
                    <span>No staff match the current filter.</span>{" "}
                    {(staffSearch.trim() !== "" ||
                      !activeOnly ||
                      clashFilter !== "all" ||
                      selectedEmployeeId !== null) && (
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        onClick={() => {
                          setClashFilter("all");
                          if (selectedEmployeeId) onClearSelectedEmployee();
                          else onStaffSearchChange("");
                          onActiveOnlyChange(true);
                        }}
                      >
                        Reset filter
                      </button>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {pendingPto.length > 0 && triageOpen && (
          <aside
            className="timeline-pto-dock"
            aria-label="Pending PTO requests"
          >
            <div className="timeline-dock-head">
              <div>
                <strong>Pending PTO ({pendingPto.length})</strong>
                <p className="fine-print" style={{ margin: "2px 0 0" }}>
                  Hover a request to spotlight its dates on the timeline.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => setTriageOpen(false)}
                aria-label="Collapse pending PTO queue"
              >
                ✕
              </button>
            </div>
            {cleanPendingPto.length > 1 && (
              <div className="timeline-dock-bulk">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy || timelineQuery.loading}
                  onClick={() => {
                    void run(
                      async () => {
                        let last = await updatePto(cleanPendingPto[0]!.entry, {
                          ...entryData(cleanPendingPto[0]!.entry),
                          status: "approved",
                        });
                        if (last.status !== "success") return last;
                        for (const item of cleanPendingPto.slice(1)) {
                          last = await updatePto(item.entry, {
                            ...entryData(item.entry),
                            status: "approved",
                          });
                          if (last.status !== "success") return last;
                        }
                        return last;
                      },
                      {
                        success: `Approved ${cleanPendingPto.length} conflict-free PTO requests.`,
                        onSuccess: timelineQuery.reload,
                        // Show the requests approved before the one that failed.
                        onFailure: timelineQuery.reload,
                      },
                    );
                  }}
                >
                  Approve all {cleanPendingPto.length} clean (0-conflict)
                </button>
              </div>
            )}
            <ul className="timeline-dock-list">
              {pendingPto.map(({ entry, overlap }) => {
                const active = spotlightRequest?.id === entry.id;
                const pendingOverlap = overlapsPending.get(entry.id);
                return (
                  <li
                    key={entry.id}
                    className={`timeline-triage-item${active ? " is-spotlight" : ""}`}
                    onMouseEnter={() => setSpotlightRequest(entry)}
                    onMouseLeave={() =>
                      setSpotlightRequest((cur) =>
                        cur?.id === entry.id ? null : cur,
                      )
                    }
                    onFocus={() => setSpotlightRequest(entry)}
                  >
                    <div className="timeline-triage-item-info">
                      <div className="timeline-triage-item-top">
                        <strong>{employeeName(entry.employee_id)}</strong>
                        {overlap > 0 ? (
                          <span className="tag tag-warn">
                            {overlap} {overlap === 1 ? "coworker" : "coworkers"}{" "}
                            off
                          </span>
                        ) : (
                          !pendingOverlap && (
                            <span className="tag tag-ok">✓ 0 clashes</span>
                          )
                        )}
                      </div>
                      <span className="fine-print">
                        {displayLocalDate(entry.start_date)}
                        {entry.end_date !== entry.start_date
                          ? ` – ${displayLocalDate(entry.end_date)}`
                          : ""}
                        {" · "}
                        {entryHours(entry)}
                      </span>
                      {pendingOverlap && (
                        <span className="fine-print">
                          Overlaps pending PTO from{" "}
                          {nameList.format(pendingOverlap.map(employeeName))}.
                        </span>
                      )}
                    </div>
                    <div className="cluster" style={{ gap: 5 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy || timelineQuery.loading}
                        onClick={() => reviewRequest(entry, true)}
                      >
                        Review &amp; approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy || timelineQuery.loading}
                        onClick={() => denyPto(entry)}
                      >
                        Deny
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        disabled={busy || timelineQuery.loading}
                        onClick={() => reviewRequest(entry)}
                      >
                        Edit
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </aside>
        )}
      </div>

      <div className="timeline-footer-bar">
        <div className="timeline-legend">
          <span>
            <span className="timeline-pill is-pto-approved">PTO</span> Approved
            (blocks)
          </span>
          <span>
            <span className="timeline-pill is-pto-requested">PTO?</span>{" "}
            Requested (warns)
          </span>
          <span>
            <span className="timeline-pill is-avail-unavailable">Away</span>{" "}
            Unavailable
          </span>
          <span>
            <span className="timeline-pill is-avail-hard_block">Block</span>{" "}
            Hard block
          </span>
          <span>
            <span className="timeline-pill is-avail-available">Avail</span>{" "}
            Available / Preferred
          </span>
        </div>
        <details className="timeline-keys-details">
          <summary>Keyboard shortcuts</summary>
          <p className="field-help" id="timeline-keys">
            Use arrows to move, Shift + Left or Right to select dates and Enter
            to choose an entry type. F2 focuses existing entries. Use Up or Down
            to browse them and Escape to return. Left from the first date moves
            to the staff name, where Enter opens their profile.
          </p>
        </details>
      </div>

      {quickPick && (
        <>
          <div
            className="board-ctx-backdrop"
            onClick={() => setQuickPick(null)}
          />
          <div
            ref={quickPickRef}
            className="timeline-quick-chooser"
            role="dialog"
            aria-modal="true"
            aria-label="Choose availability or PTO entry type"
            style={{
              left: Math.max(
                12,
                Math.min(quickPick.x, window.innerWidth - 296),
              ),
              top: Math.max(
                12,
                Math.min(quickPick.y, window.innerHeight - 230),
              ),
            }}
          >
            <div className="timeline-chooser-head">
              <div>
                <strong>{employeeName(quickPick.employeeId)}</strong>
                <span className="timeline-chooser-dates">
                  {displayLocalDate(quickPick.from)}
                  {quickPick.to !== quickPick.from
                    ? ` – ${displayLocalDate(quickPick.to)}`
                    : ""}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => setQuickPick(null)}
                aria-label="Cancel selection"
              >
                ✕
              </button>
            </div>
            <div className="timeline-chooser-grid">
              {quickChoices.map(({ label, className, choice }) => (
                <button
                  key={label}
                  type="button"
                  className={className}
                  onClick={() => chooseQuickEntry(choice)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      <EntryEditor
        editor={editor}
        employees={allEmployees}
        coworkerCount={
          timelineQuery.loading || !draft?.row || !("status" in draft.row)
            ? undefined
            : pendingPto.find(
                ({ entry }) =>
                  entry.id === draft.row?.id &&
                  entry.revision === draft.row.revision,
              )?.overlap
        }
      />
    </div>
  );
}

// Arrow keys and dragging only change the rows containing the cursor or
// selection. Keep the other staff rows intact, including existing entries.
const TimelineRow = memo(function TimelineRow({
  emp,
  days,
  cells,
  activeDate,
  selection,
  dragRange,
  spotlight,
  setDragRange,
  select,
  openNewEntry,
  openExisting,
}: {
  emp: Employee;
  days: readonly { date: string; weekday: number }[];
  cells: ReadonlyMap<string, DayEntries>;
  /** The row's tab stop: a date, null for the staff name, or undefined. */
  activeDate: string | null | undefined;
  selection: Selection | null;
  dragRange: Selection | null;
  spotlight: { readonly from: string; readonly to: string } | null;
  setDragRange: React.Dispatch<React.SetStateAction<Selection | null>>;
  select: (employee: string, date: string | null) => void;
  openNewEntry: (
    employee: string,
    from: string,
    to: string,
    anchorPoint?: { x: number; y: number },
  ) => void;
  openExisting: (entry: Entry, date: string, button: HTMLButtonElement) => void;
}) {
  const selStart = selection
    ? selection.anchorDate <= selection.hoverDate
      ? selection.anchorDate
      : selection.hoverDate
    : null;
  const selEnd = selection
    ? selection.anchorDate <= selection.hoverDate
      ? selection.hoverDate
      : selection.anchorDate
    : null;
  return (
    <tr className={spotlight ? "is-spotlight-row" : undefined}>
      <th scope="row" className="timeline-staff-name" title={emp.display_name}>
        <Link
          className="timeline-staff-link"
          to={`/employees?employee=${encodeURIComponent(emp.id)}`}
          tabIndex={activeDate === null ? 0 : -1}
          onFocus={() => {
            if (activeDate !== null) select(emp.id, null);
          }}
        >
          {emp.display_name}
        </Link>
      </th>
      {days.map((d, dayIndex) => {
        const bucket = cells.get(d.date + emp.id);
        const ptoHere = bucket?.pto ?? [];
        const availHere = bucket?.availability ?? [];
        const prevDate = dayIndex > 0 ? days[dayIndex - 1]?.date : null;
        const nextDate =
          dayIndex < days.length - 1 ? days[dayIndex + 1]?.date : null;
        const inSelection =
          selStart !== null &&
          selEnd !== null &&
          d.date >= selStart &&
          d.date <= selEnd;
        const inSpotlight =
          spotlight !== null &&
          d.date >= spotlight.from &&
          d.date <= spotlight.to;
        const isWeekend = d.weekday === 0 || d.weekday === 6;

        return (
          <td
            key={d.date}
            className={[
              isWeekend ? "is-weekend" : "",
              inSelection ? "is-selecting" : "",
              inSpotlight ? "is-spotlight" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            tabIndex={activeDate === d.date ? 0 : -1}
            aria-selected={inSelection}
            aria-label={[
              `${emp.display_name}, ${displayLocalDate(d.date)}`,
              ...ptoHere.map(
                (p) =>
                  `${ptoLabels[p.status]} PTO ${entryHoursOnDate(p, d.date)}`,
              ),
              ...availHere.map(
                (a) =>
                  `${availabilityLabels[a.entry_type]} ${entryHoursOnDate(a, d.date)}`,
              ),
            ].join(", ")}
            onFocus={(e) => {
              if (e.target === e.currentTarget && activeDate !== d.date)
                select(emp.id, d.date);
            }}
            onMouseDown={(e) => {
              if (e.button !== 0 || (e.target as HTMLElement).closest("button"))
                return;
              e.preventDefault();
              e.currentTarget.focus();
              select(emp.id, d.date);
              setDragRange({
                employeeId: emp.id,
                anchorDate: d.date,
                hoverDate: d.date,
              });
            }}
            onMouseEnter={() => {
              if (dragRange) {
                setDragRange((prev) =>
                  prev ? { ...prev, hoverDate: d.date } : null,
                );
              }
            }}
            onMouseUp={(event) => {
              if (event.button === 0 && dragRange) {
                const point = { x: event.clientX, y: event.clientY + 8 };
                // Let the trailing click finish. WebView2 otherwise
                // treats it as a click outside the new dialog.
                requestAnimationFrame(() =>
                  openNewEntry(emp.id, dragRange.anchorDate, d.date, point),
                );
              }
            }}
          >
            <div className="timeline-cell-stack">
              {ptoHere.map((p) => {
                const contLeft = prevDate != null && p.start_date <= prevDate;
                const contRight = nextDate != null && p.end_date >= nextDate;
                const spanClass =
                  contLeft && contRight
                    ? " is-span-mid"
                    : contLeft
                      ? " is-span-end"
                      : contRight
                        ? " is-span-start"
                        : "";
                const baseLabel =
                  (p.status === "approved" ? "PTO" : "PTO?") + partialSuffix(p);
                return (
                  <button
                    tabIndex={-1}
                    key={p.id}
                    type="button"
                    className={`timeline-pill is-pto-${p.status}${spanClass}`}
                    title={`${ptoLabels[p.status]} PTO · ${displayLocalDate(p.start_date)}${p.end_date !== p.start_date ? ` – ${displayLocalDate(p.end_date)}` : ""} · ${entryHoursOnDate(p, d.date)}`}
                    onClick={(e) => openExisting(p, d.date, e.currentTarget)}
                  >
                    {contLeft ? "\u00A0" : baseLabel}
                  </button>
                );
              })}
              {availHere.map((a) => {
                const contLeft = prevDate != null && a.start_date <= prevDate;
                const contRight = nextDate != null && a.end_date >= nextDate;
                const spanClass =
                  contLeft && contRight
                    ? " is-span-mid"
                    : contLeft
                      ? " is-span-end"
                      : contRight
                        ? " is-span-start"
                        : "";
                const baseLabel =
                  (a.entry_type === "available"
                    ? "Avail"
                    : a.entry_type === "preferred"
                      ? "Pref"
                      : a.entry_type === "hard_block"
                        ? "Block"
                        : "Away") + partialSuffix(a);
                return (
                  <button
                    tabIndex={-1}
                    key={a.id}
                    type="button"
                    className={`timeline-pill is-avail-${a.entry_type}${spanClass}`}
                    title={`${availabilityLabels[a.entry_type]} · ${displayLocalDate(a.start_date)}${a.end_date !== a.start_date ? ` – ${displayLocalDate(a.end_date)}` : ""} · ${entryHoursOnDate(a, d.date)}`}
                    onClick={(e) => openExisting(a, d.date, e.currentTarget)}
                  >
                    {contLeft ? "\u00A0" : baseLabel}
                  </button>
                );
              })}
            </div>
          </td>
        );
      })}
    </tr>
  );
});
