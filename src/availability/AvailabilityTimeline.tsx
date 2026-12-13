import { useTimelineKeys } from "./useTimelineKeys";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import {
  archiveEntry,
  availabilityLabels,
  entryData,
  getEntry,
  listAvailability,
  listPto,
  ptoLabels,
  saveEntry,
  updatePto,
  type AvailabilityEntry,
  type Entry,
  type EntryDraft,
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
  entryHours,
  entryWindow,
  lastTouchedDate,
  previousDate,
  windowsOverlap,
} from "./intervalPreview";
import { EntryForm } from "./EntryForm";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function localToday(): string {
  const now = new Date();
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/**
 * Team-wide visual Availability & PTO Timeline (Staff × Dates):
 * - Daily Out-of-Office Heat Strip highlighting multi-staff PTO clashes
 * - Inline 1-click Approve / Deny triage for Requested PTO
 * - Click-and-drag across dates to create an entry pre-filled with that span
 */
export function AvailabilityTimeline({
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
  const [horizon, setHorizon] = useState<14 | 28>(14);
  const [startDate, setStartDate] = useState(() => localToday());
  const [newKind, setNewKind] = useState<"pto" | "availability">("pto");

  // Click-and-drag cell range creation state
  const [dragRange, setDragRange] = useState<{
    employeeId: string;
    anchorDate: string;
    hoverDate: string;
  } | null>(null);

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
  const today = localToday();

  const timelineQuery = useCommandQuery(
    `timeline:${firstDate}:${lastDate}`,
    async () => {
      // Keep coworkers in the overlap calculation when opened from one
      // employee's profile. Include overnight entries from the preceding day.
      const filters = {
        employee_id: null,
        filter: "active" as const,
        start_date: previousDate(firstDate),
        end_date: lastDate,
      };
      const [availRes, ptoRes] = await Promise.all([
        listAvailability(filters, null),
        listPto(filters, null),
      ]);
      const availability = readCommandResult(availRes);
      const pto = readCommandResult(ptoRes);
      // Approval applies to the entire request, even outside the displayed dates.
      let start = filters.start_date,
        end = lastDate;
      for (const request of pto) {
        if (
          request.status !== "requested" ||
          lastTouchedDate(request) < firstDate
        )
          continue;
        const prior = previousDate(request.start_date);
        const last = lastTouchedDate(request);
        if (prior < start) start = prior;
        if (last > end) end = last;
      }
      const approved =
        start < filters.start_date || end > lastDate
          ? readCommandResult(
              await listPto(
                { ...filters, start_date: start, end_date: end },
                "approved",
              ),
            )
          : pto.filter((p) => p.status === "approved");
      return {
        status: "success" as const,
        data: { availability, pto, approved },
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

  const { pendingPto, cells, dailyOutCounts } = useMemo(() => {
    const visible = new Set(visibleStaff.map((e) => e.id));
    const pendingPto: { entry: PtoEntry; overlap: number }[] = [];
    const cells = new Map<
      string,
      { pto: PtoEntry[]; availability: AvailabilityEntry[] }
    >();
    const dailyOutCounts = new Map<
      string,
      { approved: number; requested: number; blocked: number }
    >();
    if (data) {
      const active = (id: string) => {
        const e = staffById.get(id);
        return e?.active_status === "active" && !e.archived_at;
      };
      const approved = data.approved
        .filter((p) => active(p.employee_id))
        .map((p) => ({ id: p.employee_id, window: entryWindow(p) }));
      const place = (entry: Entry) => {
        if (!visible.has(entry.employee_id)) return;
        const last = lastTouchedDate(entry);
        if (last < firstDate) return;
        if (
          "status" in entry &&
          entry.status === "requested" &&
          active(entry.employee_id)
        ) {
          const window = entryWindow(entry);
          const others = new Set<string>();
          for (const other of approved) {
            if (
              other.id !== entry.employee_id &&
              windowsOverlap(window, other.window)
            )
              others.add(other.id);
          }
          pendingPto.push({ entry, overlap: others.size });
        }
        for (const { date } of days) {
          if (date < entry.start_date || date > last) continue;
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
      // Each visible person contributes at most once per day.
      for (const [key, cell] of cells) {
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
    }
    return { pendingPto, cells, dailyOutCounts };
  }, [data, visibleStaff, staffById, firstDate, days]);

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
  function rememberCell() {
    originCell.current =
      document.activeElement?.closest<HTMLTableCellElement>(
        ".timeline-table td",
      ) ?? null;
  }

  function openNewEntry(
    kind: "availability" | "pto",
    employeeId: string,
    from: string,
    to: string,
  ) {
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
          ? { ...base, entry_type: "unavailable" }
          : { ...base, status: "requested" },
    });
    setFormKey((k) => k + 1);
    setFeedback(null);
    queueMicrotask(() => {
      if (drawerRef.current && !drawerRef.current.open) {
        drawerRef.current.showModal();
      }
    });
  }

  function openExisting(row: Entry, approve = false) {
    rememberCell();
    const kind = "entry_type" in row ? "availability" : "pto";
    const data = entryData(row);
    if (approve && "status" in data) data.status = "approved";
    setDraft({ kind, row, data });
    setFormKey((k) => k + 1);
    setFeedback(null);
    queueMicrotask(() => {
      if (drawerRef.current && !drawerRef.current.open) {
        drawerRef.current.showModal();
      }
    });
  }

  function closeDrawer() {
    if (drawerRef.current?.open) drawerRef.current.close();
    setDraft(null);
    setFeedback(null);
  }

  function save(formDraft: EntryDraft, dates?: readonly string[]) {
    const row = draft?.row ?? null;
    const label = "entry_type" in formDraft ? "Availability" : "PTO";
    void run(() => saveEntry(row, formDraft, dates), {
      success: dates
        ? `Saved availability for ${dates.length} ${dates.length === 1 ? "date" : "dates"}.`
        : `${label} entry saved.`,
      onSuccess: (saved) => {
        if (dates) {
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

  const keys = useTimelineKeys(visibleStaff, days, (employee, from, to) =>
    openNewEntry(newKind, employee, from, to),
  );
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
              onClick={() => setStartDate(today)}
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
          <span className="fine-print">Drag cells:</span>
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
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !visibleStaff.length}
            onClick={() => {
              const targetEmp = selectedEmployeeId ?? visibleStaff[0]?.id ?? "";
              openNewEntry(newKind, targetEmp, firstDate, firstDate);
            }}
          >
            + Add {newKind === "pto" ? "PTO" : "availability"}
          </button>
        </div>
      </div>

      {!draft && (
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={() => timelineQuery.reload()}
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
        add {newKind === "pto" ? "PTO" : "availability"}. F2 focuses existing
        entries. Use Up or Down to browse them and Escape to return.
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
                    {DAY_NAMES[d.weekday]}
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
          <tbody>
            {visibleStaff.map((emp, staffIndex) => {
              const selStart =
                selection?.employeeId === emp.id
                  ? selection.anchorDate <= selection.hoverDate
                    ? selection.anchorDate
                    : selection.hoverDate
                  : null;
              const selEnd =
                selection?.employeeId === emp.id
                  ? selection.anchorDate <= selection.hoverDate
                    ? selection.hoverDate
                    : selection.anchorDate
                  : null;
              return (
                <tr key={emp.id}>
                  <th scope="row" className="timeline-staff-name">
                    <span>{emp.display_name}</span>
                  </th>
                  {days.map((d, dayIndex) => {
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
                        tabIndex={
                          keys.active.employee === emp.id &&
                          keys.active.date === d.date
                            ? 0
                            : -1
                        }
                        aria-selected={inSelection}
                        aria-label={[
                          `${emp.display_name}, ${d.date}`,
                          ...ptoHere.map(
                            (p) =>
                              `${ptoLabels[p.status]} PTO ${entryHours(p)}`,
                          ),
                          ...availHere.map(
                            (a) =>
                              `${availabilityLabels[a.entry_type]} ${entryHours(a)}`,
                          ),
                        ].join(", ")}
                        onKeyDown={(e) =>
                          keys.navigate(e, staffIndex, dayIndex)
                        }
                        onFocus={(e) => {
                          if (
                            e.target === e.currentTarget &&
                            (keys.active.employee !== emp.id ||
                              keys.active.date !== d.date)
                          )
                            keys.select(emp.id, d.date);
                        }}
                        onMouseDown={(e) => {
                          if (
                            e.button !== 0 ||
                            (e.target as HTMLElement).closest("button")
                          )
                            return;
                          e.preventDefault();
                          e.currentTarget.focus();
                          keys.select(emp.id, d.date);
                          setDragRange({
                            employeeId: emp.id,
                            anchorDate: d.date,
                            hoverDate: d.date,
                          });
                        }}
                        onMouseEnter={() => {
                          if (dragRange?.employeeId === emp.id) {
                            setDragRange((prev) =>
                              prev ? { ...prev, hoverDate: d.date } : null,
                            );
                          }
                        }}
                        onMouseUp={(event) => {
                          if (
                            event.button === 0 &&
                            dragRange?.employeeId === emp.id &&
                            !busy
                          ) {
                            // Let the trailing click finish. WebView2 otherwise
                            // treats it as a click outside the new dialog.
                            requestAnimationFrame(() =>
                              openNewEntry(
                                newKind,
                                emp.id,
                                dragRange.anchorDate,
                                d.date,
                              ),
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
                              title={`${ptoLabels[p.status]} PTO (${p.start_date} – ${p.end_date}, ${entryHours(p)})`}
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
                              title={`${availabilityLabels[a.entry_type]} (${a.start_date} – ${a.end_date}, ${entryHours(a)})`}
                              onClick={() => openExisting(a)}
                            >
                              {a.entry_type === "available"
                                ? "Avail"
                                : a.entry_type === "preferred"
                                  ? "Pref"
                                  : a.entry_type === "hard_block"
                                    ? "Block"
                                    : "Unavail"}
                            </button>
                          ))}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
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
          <span className="timeline-pill is-avail-hard_block">Block</span>{" "}
          Unavailable / Hard block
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
                  pendingPto.find((p) => p.entry.id === draft.row?.id)?.overlap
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
            {confirmation.start_date} through {confirmation.end_date}, will stop
            affecting schedules. Archiving can&rsquo;t be undone.
          </p>
        </Confirmation>
      )}
    </div>
  );
}
