import { memo, useEffect, useMemo, useId, useRef, useState } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import {
  availabilityLabels,
  entryData,
  entryTagClass,
  listAvailability,
  listPto,
  ptoLabels,
  type AvailabilityType,
  type Entry,
  type EntryFilters,
  type PtoStatus,
} from "../lib/availabilityPto";
import type { Employee } from "../lib/employees";
import {
  displayLocalDate,
  displayLocalDateWithWeekday,
} from "../lib/localDate";
import { isActive } from "../lib/records";
import { useAnnouncement } from "../lib/announce";
import { HowItWorks, LoadError, RecordFeedback } from "../RecordControls";
import { EntryEditor } from "./EntryEditor";
import { newEntry, useEntryEditor, usePtoDecision } from "./useEntryEditor";

const availabilityFilterItems: readonly {
  value: AvailabilityType | "";
  label: string;
}[] = [
  { value: "", label: "All" },
  ...(Object.entries(availabilityLabels) as [AvailabilityType, string][]).map(
    ([value, label]) => ({ value, label }),
  ),
];

const ptoFilterItems: readonly { value: PtoStatus | ""; label: string }[] = [
  { value: "", label: "All" },
  ...(Object.entries(ptoLabels) as [PtoStatus, string][]).map(
    ([value, label]) => ({ value, label }),
  ),
];
const pageSize = 50;

export const EntryPanel = memo(function EntryPanel({
  kind,
  newType,
  setNewType,
  employees,
  defaultEmployeeId,
  filters,
  dateRangeInvalid,
}: {
  kind: "availability" | "pto";
  newType: AvailabilityType;
  setNewType: (value: AvailabilityType) => void;
  employees: readonly Employee[];
  filters: EntryFilters;
  dateRangeInvalid: boolean;
  defaultEmployeeId: string;
}) {
  const [type, setType] = useState<AvailabilityType | "">("");
  const [status, setStatus] = useState<PtoStatus | "">("");
  const filterKey = JSON.stringify({ kind, filters, type, status });
  const [page, setPage] = useState({ filterKey, offset: 0 });
  if (page.filterKey !== filterKey) setPage({ filterKey, offset: 0 });
  const { offset } = page;
  // One extra record tells us whether Next is available without a count query.
  const pageRequest = { offset, limit: pageSize + 1 };
  const entries = useCommandQuery<readonly Entry[]>(
    dateRangeInvalid ? null : JSON.stringify([filterKey, offset]),
    () =>
      kind === "availability"
        ? listAvailability(filters, type || null, pageRequest)
        : listPto(filters, status || null, pageRequest),
  );
  // Archiving or editing the last matching row can empty the current page.
  if (offset && entries.currentData?.length === 0)
    setPage({ filterKey, offset: Math.max(0, offset - pageSize) });
  useOtherScreenChanges(entries.reload);
  const editor = useEntryEditor(entries.reload);
  const quickAction = useRecordMutation();
  const decision = usePtoDecision(quickAction.run, entries.reload);
  const lastDecision = decision.last;
  // No success message: the Undo row says what was decided.
  useAnnouncement(
    lastDecision
      ? `${lastDecision.action === "approved" ? "Approved" : "Denied"} PTO for ${lastDecision.employeeName}.`
      : "",
    "polite",
    lastDecision,
  );
  const { draft, feedback, setFeedback, setConfirmation } = editor;
  const busy = editor.busy || quickAction.busy;
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const dialogOpen = !!draft || !!editor.confirmation;
  const wasOpen = useRef(false);
  useEffect(() => {
    // An archived or filtered-out row can no longer receive dialog focus.
    if (
      wasOpen.current &&
      !dialogOpen &&
      document.activeElement === document.body
    )
      heading.current?.focus();
    wasOpen.current = dialogOpen;
  }, [dialogOpen]);
  const title = kind === "availability" ? "Availability" : "Time off (PTO)";
  const noun = kind === "availability" ? "availability" : "PTO";

  const names = useMemo(
    () => new Map(employees.map((e) => [e.id, e.display_name])),
    [employees],
  );
  const employeeName = (id: string) => names.get(id) ?? "Employee unavailable";

  function choose(row: Entry | null) {
    const defaultType = type || newType;
    if (type && type !== newType) setNewType(type);
    editor.open(
      row,
      row
        ? entryData(row)
        : newEntry(
            kind,
            defaultType,
            defaultEmployeeId,
            filters.start_date ?? "",
            filters.end_date ?? filters.start_date ?? "",
          ),
    );
  }

  const showEmployee = filters.employee_id === null;
  const rows = entries.data?.slice(0, pageSize) ?? null;
  const hasNext = (entries.data?.length ?? 0) > pageSize;
  const showPagination =
    rows && !entries.stale && !entries.error && (offset > 0 || hasNext);
  const pageRange = !showPagination
    ? ""
    : rows.length === 1
      ? `Entry ${offset + 1}`
      : `Entries ${offset + 1}–${offset + rows.length}`;
  useAnnouncement(pageRange);
  const paginationBar = showPagination ? (
    <div className="toolbar avail-pager">
      <button
        type="button"
        className="btn btn-sm"
        disabled={busy || entries.loading || !offset}
        onClick={() => setPage({ filterKey, offset: offset - pageSize })}
      >
        Previous
      </button>
      <span className="display">{pageRange}</span>
      <button
        type="button"
        className="btn btn-sm"
        disabled={busy || entries.loading || !hasNext}
        onClick={() => setPage({ filterKey, offset: offset + pageSize })}
      >
        Next
      </button>
    </div>
  ) : null;
  return (
    <section className="avail-panel" aria-labelledby={titleId}>
      <h2 ref={heading} tabIndex={-1} id={titleId} className="visually-hidden">
        {title}
      </h2>
      <HowItWorks
        label={
          kind === "availability"
            ? "What each availability type means"
            : "What each PTO status means"
        }
      >
        {kind === "availability" ? (
          <>
            <p>
              <strong>Available</strong> marks times the employee can work.{" "}
              <strong>Preferred</strong> marks times they&rsquo;d rather work.{" "}
              <strong>Unavailable</strong> and <strong>Hard block</strong> both
              prevent overlapping shifts. For employees who require entered
              availability, back-to-back available windows combine to cover a
              whole shift.
            </p>
            <p>
              Unavailable, hard blocks, and approved PTO always override
              available and preferred times.
            </p>
          </>
        ) : (
          <p>
            <strong>Requested</strong> warns when assigning a shift.{" "}
            <strong>Approved</strong> blocks overlapping shifts.{" "}
            <strong>Denied</strong> and <strong>Canceled</strong> don&rsquo;t
            affect scheduling. Entry status (Active/Inactive) is separate from
            PTO status.
          </p>
        )}
        <p>
          Date filters include overnight entries that continue into the first
          morning. Entries ending exactly at midnight belong to the prior day.
        </p>
      </HowItWorks>
      <div className="toolbar avail-filter-toolbar">
        {kind === "availability" ? (
          <div
            className="segmented"
            role="group"
            aria-label="Filter by availability type"
          >
            {availabilityFilterItems.map((item) => (
              <button
                key={item.value || "all"}
                type="button"
                aria-pressed={type === item.value}
                disabled={busy}
                onClick={() => setType(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
        ) : (
          <div
            className="segmented"
            role="group"
            aria-label="Filter by PTO status"
          >
            {ptoFilterItems.map((item) => (
              <button
                key={item.value || "all"}
                type="button"
                aria-pressed={status === item.value}
                disabled={busy}
                onClick={() => setStatus(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
        <div className="toolbar-end">
          <button
            className="btn btn-primary"
            type="button"
            disabled={busy || dateRangeInvalid || employees.length === 0}
            onClick={() => choose(null)}
          >
            {kind === "availability"
              ? "Add availability entry"
              : "Add PTO entry"}
          </button>
        </div>
      </div>
      {!draft && (
        <RecordFeedback
          feedback={quickAction.feedback ?? feedback}
          busy={busy}
          onReload={() => {
            setFeedback(null);
            quickAction.setFeedback(null);
            entries.reload();
          }}
          reloadLabel="Reload entries"
        />
      )}
      {lastDecision && (
        <div className="timeline-undo-bar">
          <span>
            {lastDecision.action === "approved" ? "Approved" : "Denied"} PTO for{" "}
            <strong>{lastDecision.employeeName}</strong> (
            {lastDecision.entry.start_date === lastDecision.entry.end_date
              ? displayLocalDate(lastDecision.entry.start_date)
              : `${displayLocalDate(lastDecision.entry.start_date)} – ${displayLocalDate(lastDecision.entry.end_date)}`}
            ).
          </span>
          <div className="cluster" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={decision.undo}
            >
              Undo
            </button>
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              disabled={busy}
              onClick={decision.dismiss}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {paginationBar}
      {dateRangeInvalid ? null : entries.error ? (
        <LoadError message={entries.error} onRetry={entries.reload} />
      ) : rows === null || entries.stale ? (
        <p className="status-line" role="status">
          Loading {noun} entries…
        </p>
      ) : rows.length === 0 ? (
        <div
          className={`empty avail-empty${entries.loading ? " is-refreshing" : ""}`}
          aria-busy={entries.loading}
        >
          <p>No {noun} entries match these filters.</p>
        </div>
      ) : (
        <div
          key={offset}
          className={`table-wrap${entries.loading ? " is-refreshing" : ""}`}
          inert={entries.loading}
          aria-busy={entries.loading}
        >
          <table className="data-table avail-table">
            <caption className="visually-hidden">{title} entries</caption>
            <thead>
              <tr>
                {showEmployee && <th scope="col">Employee</th>}
                <th scope="col">
                  {kind === "availability" ? "Type" : "PTO status"}
                </th>
                <th scope="col">Dates</th>
                <th scope="col">Time</th>
                <th scope="col">Notes</th>
                <th scope="col" className="actions">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const selected = draft?.row?.id === row.id;
                const name = employeeName(row.employee_id);
                const label =
                  "entry_type" in row
                    ? availabilityLabels[row.entry_type]
                    : ptoLabels[row.status];
                const overnight =
                  row.start_time !== null &&
                  row.end_time !== null &&
                  row.end_time < row.start_time;
                const singleDay = row.start_date === row.end_date;
                const canQuickTriage =
                  !("entry_type" in row) &&
                  row.status === "requested" &&
                  isActive(row);
                const recordDimmed = !isActive(row);
                return (
                  <tr
                    key={row.id}
                    className={`avail-row${selected ? " is-selected" : ""}`}
                    aria-current={selected ? "true" : undefined}
                    onClick={(e) => {
                      if (
                        busy ||
                        (e.target instanceof Element &&
                          e.target.closest("button, a, input, select"))
                      )
                        return;
                      choose(row);
                    }}
                  >
                    {showEmployee && <td>{name}</td>}
                    <td>
                      <span className="cluster avail-status-cell">
                        <span
                          className={
                            entryTagClass[
                              "entry_type" in row ? row.entry_type : row.status
                            ]
                          }
                        >
                          {label}
                        </span>
                        {recordDimmed && <RecordStatusTag record={row} />}
                      </span>
                    </td>
                    <td>
                      {singleDay ? (
                        <span className="display">
                          {displayLocalDateWithWeekday(row.start_date)}
                        </span>
                      ) : (
                        <>
                          <span className="display">
                            {displayLocalDateWithWeekday(row.start_date)}
                          </span>{" "}
                          –{" "}
                          <span className="display">
                            {displayLocalDateWithWeekday(row.end_date)}
                          </span>
                        </>
                      )}
                    </td>
                    <td>
                      {row.is_full_day ? (
                        "All day"
                      ) : (
                        <span className="cluster avail-window">
                          <span className="display">
                            {row.start_time}–{row.end_time}
                          </span>
                          {overnight && <span className="tag">Overnight</span>}
                        </span>
                      )}
                    </td>
                    <td
                      className="avail-notes-cell"
                      title={row.notes ?? undefined}
                    >
                      {row.notes ? (
                        row.notes
                      ) : (
                        <span className="avail-notes-empty">—</span>
                      )}
                    </td>
                    <td className="actions">
                      {canQuickTriage && (
                        <>
                          <button
                            className="btn btn-sm btn-primary"
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              decision.decide(row, "approved", name, null)
                            }
                          >
                            Approve
                            <span className="visually-hidden">
                              {" "}
                              PTO for {name}
                            </span>
                          </button>
                          <button
                            className="btn btn-sm"
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              decision.decide(row, "denied", name, null)
                            }
                          >
                            Deny
                            <span className="visually-hidden">
                              {" "}
                              PTO for {name}
                            </span>
                          </button>
                        </>
                      )}
                      <button
                        className="btn btn-sm"
                        type="button"
                        disabled={busy}
                        onClick={() => choose(row)}
                      >
                        {row.archived_at ? "View" : "Edit"}
                        <span className="visually-hidden">
                          {" "}
                          {label} entry for {name},{" "}
                          {singleDay
                            ? row.start_date
                            : `${row.start_date} through ${row.end_date}`}
                        </span>
                      </button>
                      {!row.archived_at && (
                        <button
                          className="btn btn-sm btn-quiet"
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmation(row)}
                        >
                          Archive
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {paginationBar}
      <EntryEditor editor={editor} employees={employees} />
    </section>
  );
});
