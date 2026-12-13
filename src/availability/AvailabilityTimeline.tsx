import { useMemo, useRef, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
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
    `timeline:${firstDate}:${lastDate}:${selectedEmployeeId ?? "all"}`,
    async () => {
      const filters = {
        employee_id: selectedEmployeeId,
        filter: "active" as const,
        start_date: firstDate,
        end_date: lastDate,
      };
      const [availRes, ptoRes] = await Promise.all([
        listAvailability(filters, null),
        listPto(filters, null),
      ]);
      const avail = readCommandResult(availRes);
      const pto = readCommandResult(ptoRes);
      return {
        status: "success" as const,
        data: { availability: avail, pto },
      };
    },
  );

  const data = timelineQuery.data;
  const visibleStaff = selectedEmployeeId
    ? employees.filter((e) => e.id === selectedEmployeeId)
    : employees;

  // Pending PTO requests visible in this date window (for 1-click triage strip)
  const pendingPto = useMemo(() => {
    if (!data) return [];
    return data.pto.filter((p) => p.status === "requested");
  }, [data]);

  // Daily out-of-office counts (Approved PTO + Requested PTO + Hard Block / Unavailable)
  const dailyOutCounts = useMemo(() => {
    const map = new Map<
      string,
      { approved: number; requested: number; blocked: number }
    >();
    for (const d of days)
      map.set(d.date, { approved: 0, requested: 0, blocked: 0 });
    if (!data) return map;
    for (const p of data.pto) {
      if (p.status !== "approved" && p.status !== "requested") continue;
      for (const d of days) {
        if (d.date >= p.start_date && d.date <= p.end_date) {
          const b = map.get(d.date)!;
          if (p.status === "approved") b.approved += 1;
          else b.requested += 1;
        }
      }
    }
    for (const a of data.availability) {
      if (a.entry_type !== "hard_block" && a.entry_type !== "unavailable")
        continue;
      for (const d of days) {
        if (d.date >= a.start_date && d.date <= a.end_date) {
          map.get(d.date)!.blocked += 1;
        }
      }
    }
    return map;
  }, [data, days]);

  const entriesByEmp = useMemo(() => {
    const map = new Map<
      string,
      { pto: PtoEntry[]; availability: AvailabilityEntry[] }
    >();
    if (!data) return map;
    for (const p of data.pto) {
      if (p.status === "denied" || p.status === "canceled") continue;
      const bucket = map.get(p.employee_id) ?? { pto: [], availability: [] };
      bucket.pto.push(p);
      map.set(p.employee_id, bucket);
    }
    for (const a of data.availability) {
      const bucket = map.get(a.employee_id) ?? { pto: [], availability: [] };
      bucket.availability.push(a);
      map.set(a.employee_id, bucket);
    }
    return map;
  }, [data]);

  const employeeName = (id: string) =>
    allEmployees.find((e) => e.id === id)?.display_name ?? "Employee";

  function shiftWindow(deltaDays: number) {
    const parsed = parseLocalDate(startDate);
    if (!parsed.ok) return;
    const moved = addLocalDays(parsed.value, deltaDays);
    if (moved.ok) setStartDate(formatLocalDate(moved.value));
  }

  function openNewEntry(
    kind: "availability" | "pto",
    employeeId: string,
    from: string,
    to: string,
  ) {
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

  function openExisting(row: Entry) {
    const kind = "entry_type" in row ? "availability" : "pto";
    setDraft({ kind, row, data: entryData(row) });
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

  function save(formDraft: EntryDraft) {
    const row = draft?.row ?? null;
    const label = "entry_type" in formDraft ? "Availability" : "PTO";
    void run(() => saveEntry(row, formDraft), {
      success: `${label} entry saved.`,
      onSuccess: (saved) => {
        setDraft({
          kind: "entry_type" in saved ? "availability" : "pto",
          row: saved,
          data: entryData(saved),
        });
        timelineQuery.reload();
      },
    });
  }

  function quickDecidePto(entry: PtoEntry, status: "approved" | "denied") {
    const updated = {
      employee_id: entry.employee_id,
      start_date: entry.start_date,
      end_date: entry.end_date,
      is_full_day: entry.is_full_day,
      start_time: entry.start_time,
      end_time: entry.end_time,
      active_status: entry.active_status,
      notes: entry.notes,
      status,
    };
    void run(() => updatePto(entry, updated), {
      success:
        status === "approved"
          ? `Approved PTO for ${employeeName(entry.employee_id)}.`
          : `Denied PTO for ${employeeName(entry.employee_id)}.`,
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

  function countOverlappingOut(entry: PtoEntry): number {
    if (!data) return 0;
    const others = new Set<string>();
    for (const p of data.pto) {
      if (
        p.id !== entry.id &&
        p.employee_id !== entry.employee_id &&
        p.status === "approved" &&
        p.start_date <= entry.end_date &&
        p.end_date >= entry.start_date
      ) {
        others.add(p.employee_id);
      }
    }
    return others.size;
  }

  function commitDragRange() {
    if (!dragRange) return;
    const { employeeId, anchorDate, hoverDate } = dragRange;
    setDragRange(null);
    openNewEntry(newKind, employeeId, anchorDate, hoverDate);
  }

  return (
    <div
      className="timeline-section"
      onMouseUp={() => {
        if (dragRange) commitDragRange();
      }}
    >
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
            disabled={busy || allEmployees.length === 0}
            onClick={() => {
              const targetEmp =
                selectedEmployeeId ??
                visibleStaff[0]?.id ??
                allEmployees[0]?.id ??
                "";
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
            {pendingPto.map((entry) => {
              const overlap = countOverlappingOut(entry);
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
                    {overlap > 0 && (
                      <span className="tag tag-warn" style={{ marginLeft: 8 }}>
                        {overlap} other {overlap === 1 ? "staff" : "staff"}{" "}
                        already off
                      </span>
                    )}
                  </div>
                  <div className="cluster" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy}
                      onClick={() => quickDecidePto(entry, "approved")}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => quickDecidePto(entry, "denied")}
                    >
                      Deny
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      disabled={busy}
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

      <div
        className="timeline-wrap"
        role="region"
        aria-label="Team availability and PTO timeline"
      >
        <table
          className="timeline-table"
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
            {visibleStaff.map((emp) => {
              const bucket = entriesByEmp.get(emp.id);
              const selStart =
                dragRange?.employeeId === emp.id
                  ? dragRange.anchorDate <= dragRange.hoverDate
                    ? dragRange.anchorDate
                    : dragRange.hoverDate
                  : null;
              const selEnd =
                dragRange?.employeeId === emp.id
                  ? dragRange.anchorDate <= dragRange.hoverDate
                    ? dragRange.hoverDate
                    : dragRange.anchorDate
                  : null;
              return (
                <tr key={emp.id}>
                  <th scope="row" className="timeline-staff-name">
                    <span>{emp.display_name}</span>
                  </th>
                  {days.map((d) => {
                    const ptoHere = (bucket?.pto ?? []).filter(
                      (p) => d.date >= p.start_date && d.date <= p.end_date,
                    );
                    const availHere = (bucket?.availability ?? []).filter(
                      (a) => d.date >= a.start_date && d.date <= a.end_date,
                    );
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
                        onMouseDown={(e) => {
                          if ((e.target as HTMLElement).closest("button"))
                            return;
                          e.preventDefault();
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
                      >
                        <div className="timeline-cell-stack">
                          {ptoHere.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className={`timeline-pill is-pto-${p.status}`}
                              title={`${ptoLabels[p.status]} PTO (${p.start_date} – ${p.end_date})`}
                              onClick={() => openExisting(p)}
                            >
                              {p.status === "approved" ? "PTO" : "PTO?"}
                            </button>
                          ))}
                          {availHere.map((a) => (
                            <button
                              key={a.id}
                              type="button"
                              className={`timeline-pill is-avail-${a.entry_type}`}
                              title={`${availabilityLabels[a.entry_type]} (${a.start_date} – ${a.end_date})`}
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
          if (!busy) closeDrawer();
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
                onClick={closeDrawer}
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
                key={formKey}
                noun={draft.kind === "pto" ? "PTO" : "availability"}
                row={draft.row}
                initial={draft.data}
                employees={allEmployees}
                busy={busy}
                headingRef={formHeading}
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
