import { shortWeekdays } from "../lib/calendar";
import { useLocalToday } from "../hooks/useLocalToday";
import { LabelSelect } from "../employees/LabelSelect";
import { useTimelineKeys } from "./useTimelineKeys";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import {
  archiveEntry,
  availabilityLabels,
  entryData,
  getEntry,
  loadSchedulingEntries,
  listPto,
  ptoLabels,
  saveEntry,
  updatePto,
  type AvailabilityEntry,
  type AvailabilityType,
  type Entry,
  type EntryDraft,
  type Occurrence,
  type PtoEntry,
} from "../lib/availabilityPto";
import { trapDialogFocus } from "../lib/dialogFocus";
import type { Employee } from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import {
  addLocalDays,
  formatLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { errorText } from "../lib/recordFeedback";
import { Confirmation, LoadError, RecordFeedback } from "../RecordControls";
import {
  entryDatesInWindow,
  entryHours,
  entryHoursOnDate,
  approvedWindows,
  lastTouchedDate,
  overlappingCoworkers,
} from "./intervalPreview";
import { EntryForm } from "./EntryForm";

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
  employees,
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

  // Click-and-drag cell range creation state
  const [dragRange, setDragRange] = useState<Selection | null>(null);

  // Selected entry drawer state
  const [draft, setDraft] = useState<{
    kind: "availability" | "pto";
    row: Entry | null;
    data: EntryDraft;
  } | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [confirmation, setConfirmation] = useState<Entry | null>(null);
  const [reading, setReading] = useState(false);

  const mutation = useRecordMutation();
  const { feedback, setFeedback, run } = mutation;
  const busy = mutation.busy || reading;
  const closeRequest = useRef<(() => void) | null>(null);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const formHeading = useRef<HTMLHeadingElement>(null);

  // Opening an empty dialog before React commits the form leaves focus on
  // the dialog itself, especially after a drag across multiple dates.
  useEffect(() => {
    const drawer = drawerRef.current;
    if (draft && drawer && !drawer.open) drawer.showModal();
  }, [draft]);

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
  const visibleStaff = useMemo(
    () =>
      selectedEmployeeId
        ? employees.filter((e) => e.id === selectedEmployeeId)
        : employees,
    [employees, selectedEmployeeId],
  );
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

  const originCell = useRef<HTMLTableCellElement | null>(null);
  useEffect(() => {
    if (draft || busy || timelineQuery.loading) return;
    const cell = originCell.current;
    originCell.current = null;
    if (
      cell?.isConnected &&
      (document.activeElement === document.body ||
        document.activeElement === cell)
    )
      cell.focus();
  }, [draft, busy, timelineQuery.loading]);
  const rememberCell = useCallback(() => {
    originCell.current =
      document.activeElement?.closest<HTMLTableCellElement>(
        ".timeline-table td",
      ) ?? null;
  }, []);

  const openNewEntry = useCallback(
    (employeeId: string, from: string, to: string) => {
      const kind = newKind;
      rememberCell();
      const [a, b] = from <= to ? [from, to] : [to, from];
      const base = {
        employee_id: employeeId,
        start_date: a,
        end_date: b,
        is_full_day: true,
        start_time: null,
        end_time: null,
        active_status: "active" as const,
        notes: null,
      };
      setDraft({
        kind,
        row: null,
        data:
          kind === "availability"
            ? { ...base, entry_type: newType }
            : { ...base, status: "requested" },
      });
      setFormKey((k) => k + 1);
      setFeedback(null);
    },
    [newKind, newType, rememberCell, setFeedback],
  );

  const openExisting = useCallback(
    (row: Entry, approve = false) => {
      rememberCell();
      const kind = "entry_type" in row ? "availability" : "pto";
      const data = entryData(row);
      if (approve && "status" in data) data.status = "approved";
      setDraft({ kind, row, data });
      setFormKey((k) => k + 1);
      setFeedback(null);
    },
    [rememberCell, setFeedback],
  );

  function closeDrawer() {
    if (drawerRef.current?.open) drawerRef.current.close();
    setDraft(null);
    setFeedback(null);
  }

  function save(
    formDraft: EntryDraft,
    dates?: readonly string[],
    following?: readonly Occurrence[],
  ) {
    const row = draft?.row ?? null;
    const label = "entry_type" in formDraft ? "Availability" : "PTO";
    void run(() => saveEntry(row, formDraft, dates, following), {
      success: following
        ? `Updated availability for ${following.length} ${following.length === 1 ? "date" : "dates"}.`
        : dates
          ? `Saved availability for ${dates.length} ${dates.length === 1 ? "date" : "dates"}.`
          : `${label} entry saved.`,
      onSuccess: (saved) => {
        if (dates || following) {
          closeDrawer();
          timelineQuery.reload();
          return;
        }
        setDraft({
          kind: "entry_type" in saved ? "availability" : "pto",
          row: saved,
          data: entryData(saved),
        });
        timelineQuery.reload();
      },
    });
  }

  function denyPto(entry: PtoEntry) {
    const updated = {
      employee_id: entry.employee_id,
      start_date: entry.start_date,
      end_date: entry.end_date,
      is_full_day: entry.is_full_day,
      start_time: entry.start_time,
      end_time: entry.end_time,
      active_status: entry.active_status,
      notes: entry.notes,
      status: "denied" as const,
    };
    void run(() => updatePto(entry, updated), {
      success: `Denied PTO for ${employeeName(entry.employee_id)}.`,
      onSuccess: () => {
        timelineQuery.reload();
      },
    });
  }

  function archive(row: Entry) {
    void run(() => archiveEntry(row), {
      success: "Entry archived.",
      onSuccess: () => {
        setConfirmation(null);
        closeDrawer();
        timelineQuery.reload();
      },
      onFailure: () => setConfirmation(null),
    });
  }

  async function reloadCurrent() {
    const row = draft?.row;
    if (!row) return;
    setReading(true);
    try {
      const fresh = readCommandResult(await getEntry(row));
      setDraft({
        kind: "entry_type" in fresh ? "availability" : "pto",
        row: fresh,
        data: entryData(fresh),
      });
      timelineQuery.reload();
      setFeedback({
        message: "Loaded the latest saved version.",
        stale: false,
        failed: false,
      });
    } catch (e) {
      setFeedback({ message: errorText(e), stale: false, failed: true });
    } finally {
      setReading(false);
    }
  }

  const keys = useTimelineKeys(visibleStaff, days, openNewEntry);
  const selection = dragRange ?? keys.range;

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
          <span className="fine-print">Drag to add</span>
          <div
            className="segmented"
            role="group"
            aria-label="Drag to create type"
          >
            <button
              type="button"
              aria-pressed={newKind === "pto"}
              onClick={() => setNewKind("pto")}
            >
              PTO
            </button>
            <button
              type="button"
              aria-pressed={newKind === "availability"}
              onClick={() => setNewKind("availability")}
            >
              Availability
            </button>
          </div>
          {newKind === "availability" && (
            <div className="timeline-type">
              <LabelSelect
                label="New entry type"
                labels={availabilityLabels}
                value={newType}
                onChange={setNewType}
                disabled={busy}
              />
            </div>
          )}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !visibleStaff.length}
            onClick={() => {
              const targetEmp =
                visibleStaff.length === 1 ? (visibleStaff[0]?.id ?? "") : "";
              openNewEntry(targetEmp, firstDate, firstDate);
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

      {pendingPto.length > 0 && (
        <div className="timeline-pto-triage" aria-label="Pending PTO requests">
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
                      onClick={() => openExisting(entry, true)}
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
                      onClick={() => openExisting(entry)}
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
      <p className="field-help" id="timeline-keys">
        Use arrows to move, Shift + Left or Right to select dates and Enter to
        add {newLabel}. F2 focuses existing entries. Use Up or Down to browse
        them and Escape to return.
      </p>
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
                >
                  <span className="timeline-day-wd">
                    {shortWeekdays[d.weekday]}
                  </span>
                  <span className="timeline-day-num">{d.date.slice(8)}</span>
                </th>
              ))}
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
          <tbody onKeyDown={keys.navigate}>
            {visibleStaff.map((emp) => (
              <TimelineRow
                key={emp.id}
                emp={emp}
                days={days}
                cells={cells}
                activeDate={
                  keys.active.employee === emp.id ? keys.active.date : undefined
                }
                selection={selection?.employeeId === emp.id ? selection : null}
                dragRange={dragRange?.employeeId === emp.id ? dragRange : null}
                setDragRange={setDragRange}
                select={keys.select}
                openNewEntry={openNewEntry}
                openExisting={openExisting}
                busy={busy}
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
                        onStaffSearchChange("");
                        onActiveOnlyChange(true);
                        if (selectedEmployeeId) onClearSelectedEmployee();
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

      <div className="timeline-legend">
        <span>
          <span className="timeline-pill is-pto-approved">PTO</span> Approved
          (blocks)
        </span>
        <span>
          <span className="timeline-pill is-pto-requested">PTO?</span> Requested
          (warns)
        </span>
        <span>
          <span className="timeline-pill is-avail-unavailable">Away</span>{" "}
          Unavailable
        </span>
        <span>
          <span className="timeline-pill is-avail-hard_block">Block</span> Hard
          block
        </span>
        <span>
          <span className="timeline-pill is-avail-available">Avail</span>{" "}
          Available / Preferred
        </span>
      </div>

      <dialog
        closedby="any"
        ref={drawerRef}
        className="sheet"
        aria-label={
          draft
            ? draft.row
              ? `Edit ${draft.kind === "pto" ? "PTO" : "availability"} entry`
              : `New ${draft.kind === "pto" ? "PTO" : "availability"} entry`
            : "Entry editor"
        }
        onKeyDown={trapDialogFocus}
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) closeRequest.current?.();
        }}
      >
        {draft && (
          <>
            <div className="sheet-header">
              <div>
                <h2 ref={formHeading} tabIndex={-1}>
                  {draft.row
                    ? `Edit ${draft.kind === "pto" ? "PTO" : "availability"} entry`
                    : `New ${draft.kind === "pto" ? "PTO" : "availability"} entry`}
                </h2>
              </div>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                disabled={busy}
                onClick={() => closeRequest.current?.()}
              >
                Close
              </button>
            </div>
            {feedback && (
              <div className="sheet-feedback-pin">
                <RecordFeedback
                  feedback={feedback}
                  busy={busy}
                  onReload={() => void reloadCurrent()}
                />
              </div>
            )}
            <div className="sheet-body">
              <EntryForm
                coworkerCount={
                  timelineQuery.loading
                    ? undefined
                    : pendingPto.find(
                        ({ entry }) =>
                          entry.id === draft.row?.id &&
                          entry.revision === draft.row.revision,
                      )?.overlap
                }
                key={formKey}
                noun={draft.kind === "pto" ? "PTO" : "availability"}
                row={draft.row}
                initial={draft.data}
                employees={allEmployees}
                busy={busy}
                headingRef={formHeading}
                closeRequest={closeRequest}
                inDrawer
                onSave={save}
                onCancel={closeDrawer}
                onArchive={() => {
                  if (draft.row) setConfirmation(draft.row);
                }}
              />
            </div>
          </>
        )}
      </dialog>

      {confirmation && (
        <Confirmation
          title="Archive entry?"
          confirmLabel="Archive"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={() => archive(confirmation)}
          onCancel={() => setConfirmation(null)}
        >
          <p>
            The entry for {employeeName(confirmation.employee_id)},{" "}
            {confirmation.start_date} through {confirmation.end_date} (
            {entryHours(confirmation)}), will stop affecting schedules.
            Archiving can&rsquo;t be undone. Any unsaved edits will be
            discarded.
          </p>
        </Confirmation>
      )}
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
  busy,
}: {
  emp: Employee;
  days: readonly { date: string; weekday: number }[];
  cells: ReadonlyMap<string, DayEntries>;
  activeDate: string | undefined;
  selection: Selection | null;
  dragRange: Selection | null;
  setDragRange: React.Dispatch<React.SetStateAction<Selection | null>>;
  select: (employee: string, date: string) => void;
  openNewEntry: (employee: string, from: string, to: string) => void;
  openExisting: (entry: Entry) => void;
  busy: boolean;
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
              if (event.button === 0 && dragRange && !busy) {
                // Let the trailing click finish. WebView2 otherwise
                // treats it as a click outside the new dialog.
                requestAnimationFrame(() =>
                  openNewEntry(emp.id, dragRange.anchorDate, d.date),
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
                  onClick={() => openExisting(p)}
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
                  onClick={() => openExisting(a)}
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
