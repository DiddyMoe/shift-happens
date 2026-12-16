import { shortMonths, shortWeekdays } from "../lib/calendar";
import { useLocalToday } from "../hooks/useLocalToday";
import { useTimelineKeys } from "./useTimelineKeys";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import type { Employee } from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import {
  addLocalDays,
  formatLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { LoadError, RecordFeedback } from "../RecordControls";
import {
  entryDatesInWindow,
  entryHours,
  entryHoursOnDate,
  approvedWindows,
  lastTouchedDate,
  overlappingCoworkers,
} from "./intervalPreview";
import { EntryEditor } from "./EntryEditor";
import { newEntry, useEntryEditor } from "./useEntryEditor";

type Selection = {
  employeeId: string;
  anchorDate: string;
  hoverDate: string;
};

type DayEntries = {
  pto: PtoEntry[];
  availability: AvailabilityEntry[];
};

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
  newKind,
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
  horizon: 14 | 28;
  setHorizon: (days: 14 | 28) => void;
  newKind: "availability" | "pto";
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
  const newLabel = newKind === "pto" ? "PTO" : availabilityLabels[newType];

  // Click-and-drag cell range creation state + drag-first cursor chooser
  const [dragRange, setDragRange] = useState<Selection | null>(null);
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
        return e?.active_status === "active" && !e.archived_at;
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

  const { pendingPto, dailyOutCounts } = useMemo(() => {
    const visible = new Set(visibleStaff.map((e) => e.id));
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
  }, [requests, cells, visibleStaff]);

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
    const parsed = parseLocalDate(startDate);
    if (!parsed.ok) return;
    const moved = addLocalDays(parsed.value, deltaDays);
    if (moved.ok) setStartDate(formatLocalDate(moved.value));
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

  function chooseQuickEntry(
    choice:
      | { kind: "pto"; status: PtoStatus }
      | { kind: "availability"; entryType: AvailabilityType },
  ) {
    if (!quickPick) return;
    const { employeeId, from, to } = quickPick;
    setQuickPick(null);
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

  const keys = useTimelineKeys(visibleStaff, days, openNewEntry);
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
    const row = visibleStaff.findIndex((e) => e.id === entry.employee_id);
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

  const [lastDenied, setLastDenied] = useState<PtoEntry | null>(null);

  function denyPto(entry: PtoEntry) {
    rememberRequest(entry);
    const updated = { ...entryData(entry), status: "denied" as const };
    void run(() => updatePto(entry, updated), {
      success: `Denied PTO for ${employeeName(entry.employee_id)}.`,
      onSuccess: (saved) => {
        setLastDenied(saved);
        timelineQuery.reload();
      },
    });
  }

  function undoDenyPto() {
    if (!lastDenied || busy) return;
    const restored = { ...entryData(lastDenied), status: "requested" as const };
    void run(() => updatePto(lastDenied, restored), {
      success: `Restored PTO request for ${employeeName(lastDenied.employee_id)}.`,
      onSuccess: () => {
        setLastDenied(null);
        timelineQuery.reload();
      },
      onFailure: () => setLastDenied(null),
    });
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
              {firstDate} – {lastDate}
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
              <button
                type="button"
                aria-pressed={horizon === 14}
                onClick={() => setHorizon(14)}
              >
                2W
              </button>
              <button
                type="button"
                aria-pressed={horizon === 28}
                onClick={() => setHorizon(28)}
              >
                4W
              </button>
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
            {selectedEmployeeId && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={onClearSelectedEmployee}
              >
                {selectedEmployeeName ?? "Selected"} ×
              </button>
            )}
          </div>
        </div>

        <div className="cluster">
          <span className="fine-print">Click or drag dates to add</span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !visibleStaff.length}
            onClick={() => {
              const targetEmp =
                visibleStaff.length === 1 ? (visibleStaff[0]?.id ?? "") : "";
              open(
                null,
                newEntry(newKind, newType, targetEmp, firstDate, firstDate),
              );
            }}
          >
            + Add {newLabel}
          </button>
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
      {!draft && lastDenied && (
        <div className="timeline-undo-bar" role="status">
          <span>
            Denied PTO for{" "}
            <strong>{employeeName(lastDenied.employee_id)}</strong> (
            {lastDenied.start_date}
            {lastDenied.end_date !== lastDenied.start_date
              ? ` – ${lastDenied.end_date}`
              : ""}
            ).
          </span>
          <div className="cluster" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={undoDenyPto}
            >
              Undo deny
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => setLastDenied(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {pendingPto.length > 0 && (
        <div
          className="timeline-pto-triage"
          role="group"
          aria-label="Pending PTO requests"
        >
          <div className="timeline-triage-head">
            <strong>
              Pending PTO requests in this window ({pendingPto.length})
            </strong>
            <span className="fine-print">
              Review overlapping team absences before approving
            </span>
          </div>
          <ul className="timeline-triage-list">
            {pendingPto.map(({ entry, overlap }) => {
              return (
                <li key={entry.id} className="timeline-triage-item">
                  <div>
                    <strong>{employeeName(entry.employee_id)}</strong>{" "}
                    <span className="display">
                      {entry.start_date}
                      {entry.end_date !== entry.start_date
                        ? ` – ${entry.end_date}`
                        : ""}
                    </span>
                    {" · "}
                    {entryHours(entry)}
                    {overlap > 0 && (
                      <span className="tag tag-warn" style={{ marginLeft: 8 }}>
                        {overlap} other {overlap === 1 ? "person" : "people"} on
                        approved PTO
                      </span>
                    )}
                  </div>
                  <div className="cluster" style={{ gap: 6 }}>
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
          `Selected ${keys.range.anchorDate} to ${keys.range.hoverDate}`}
      </div>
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
              "--staff-count": Math.max(1, visibleStaff.length),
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
                    <span className="timeline-day-num">{d.date.slice(8)}</span>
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
              visibleStaff.map((emp) => (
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
                  setDragRange={setDragRange}
                  select={keys.select}
                  openNewEntry={openNewEntry}
                  openExisting={openExisting}
                />
              ))}
            {visibleStaff.length === 0 && (
              <tr>
                <td colSpan={days.length + 1} className="muted">
                  <span>No staff match the current filter.</span>{" "}
                  {(staffSearch.trim() !== "" ||
                    !activeOnly ||
                    selectedEmployeeId !== null) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      onClick={() => {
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
            to browse them and Escape to return.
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
                  {quickPick.from}
                  {quickPick.to !== quickPick.from ? ` – ${quickPick.to}` : ""}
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
              <button
                type="button"
                className="timeline-chooser-btn is-pto-approved"
                onClick={() =>
                  chooseQuickEntry({ kind: "pto", status: "approved" })
                }
              >
                Approved PTO
              </button>
              <button
                type="button"
                className="timeline-chooser-btn is-pto-requested"
                onClick={() =>
                  chooseQuickEntry({ kind: "pto", status: "requested" })
                }
              >
                Requested PTO
              </button>
              <button
                type="button"
                className="timeline-chooser-btn"
                onClick={() =>
                  chooseQuickEntry({
                    kind: "availability",
                    entryType: "unavailable",
                  })
                }
              >
                Unavailable
              </button>
              <button
                type="button"
                className="timeline-chooser-btn"
                onClick={() =>
                  chooseQuickEntry({
                    kind: "availability",
                    entryType: "hard_block",
                  })
                }
              >
                Hard block
              </button>
              <button
                type="button"
                className="timeline-chooser-btn is-avail"
                onClick={() =>
                  chooseQuickEntry({
                    kind: "availability",
                    entryType: "available",
                  })
                }
              >
                Available
              </button>
              <button
                type="button"
                className="timeline-chooser-btn is-avail"
                onClick={() =>
                  chooseQuickEntry({
                    kind: "availability",
                    entryType: "preferred",
                  })
                }
              >
                Preferred
              </button>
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
  setDragRange,
  select,
  openNewEntry,
  openExisting,
}: {
  emp: Employee;
  days: readonly { date: string; weekday: number }[];
  cells: ReadonlyMap<string, DayEntries>;
  activeDate: string | undefined;
  selection: Selection | null;
  dragRange: Selection | null;
  setDragRange: React.Dispatch<React.SetStateAction<Selection | null>>;
  select: (employee: string, date: string) => void;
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
    <tr>
      <th scope="row" className="timeline-staff-name" title={emp.display_name}>
        <span>{emp.display_name}</span>
      </th>
      {days.map((d) => {
        const bucket = cells.get(d.date + emp.id);
        const ptoHere = bucket?.pto ?? [];
        const availHere = bucket?.availability ?? [];
        const inSelection =
          selStart !== null &&
          selEnd !== null &&
          d.date >= selStart &&
          d.date <= selEnd;
        const isWeekend = d.weekday === 0 || d.weekday === 6;

        return (
          <td
            key={d.date}
            className={[
              isWeekend ? "is-weekend" : "",
              inSelection ? "is-selecting" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            tabIndex={activeDate === d.date ? 0 : -1}
            aria-selected={inSelection}
            aria-label={[
              `${emp.display_name}, ${d.date}`,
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
              {ptoHere.map((p) => (
                <button
                  tabIndex={-1}
                  key={p.id}
                  type="button"
                  className={`timeline-pill is-pto-${p.status}`}
                  title={`${ptoLabels[p.status]} PTO · ${d.date} · ${entryHoursOnDate(p, d.date)}`}
                  onClick={(e) => openExisting(p, d.date, e.currentTarget)}
                >
                  {p.status === "approved" ? "PTO" : "PTO?"}
                </button>
              ))}
              {availHere.map((a) => (
                <button
                  tabIndex={-1}
                  key={a.id}
                  type="button"
                  className={`timeline-pill is-avail-${a.entry_type}`}
                  title={`${availabilityLabels[a.entry_type]} · ${d.date} · ${entryHoursOnDate(a, d.date)}`}
                  onClick={(e) => openExisting(a, d.date, e.currentTarget)}
                >
                  {a.entry_type === "available"
                    ? "Avail"
                    : a.entry_type === "preferred"
                      ? "Pref"
                      : a.entry_type === "hard_block"
                        ? "Block"
                        : "Away"}
                </button>
              ))}
            </div>
          </td>
        );
      })}
    </tr>
  );
});
