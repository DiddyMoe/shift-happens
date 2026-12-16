import { memo, useEffect, useMemo, useId, useRef, useState } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { LabelSelect } from "../employees/LabelSelect";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import {
  availabilityLabels,
  entryData,
  listAvailability,
  listPto,
  ptoLabels,
  type AvailabilityType,
  type Entry,
  type EntryFilters,
  type PtoStatus,
} from "../lib/availabilityPto";
import type { Employee } from "../lib/employees";
import { HowItWorks, LoadError, RecordFeedback } from "../RecordControls";
import { EntryEditor } from "./EntryEditor";
import { newEntry, useEntryEditor } from "./useEntryEditor";

const typeFilterLabels = { "": "All types", ...availabilityLabels };
const statusFilterLabels = { "": "All statuses", ...ptoLabels };
// Tags match the Availability Timeline semantics: ok supplies coverage, plain
// is a soft preference, warn is requested PTO, neutral strong-bordered block
// marks unavailable/hard block, danger is reserved for approved PTO, and muted
// has no scheduling effect.
const effectTags: Record<AvailabilityType | PtoStatus, string> = {
  available: "tag tag-ok",
  preferred: "tag",
  unavailable: "tag tag-block",
  hard_block: "tag tag-block",
  requested: "tag tag-warn",
  approved: "tag tag-danger",
  denied: "tag tag-muted",
  canceled: "tag tag-muted",
};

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
  const { draft, busy, feedback, setFeedback, setConfirmation } = editor;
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
    editor.open(
      row,
      row
        ? entryData(row)
        : newEntry(
            kind,
            newType,
            defaultEmployeeId,
            filters.start_date ?? "",
            filters.end_date ?? filters.start_date ?? "",
          ),
    );
  }

  const showEmployee = filters.employee_id === null;
  const rows = entries.data?.slice(0, pageSize) ?? null;
  const hasNext = (entries.data?.length ?? 0) > pageSize;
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
      <div className="toolbar">
        {kind === "availability" ? (
          <LabelSelect
            label="Filter by type"
            labels={typeFilterLabels}
            value={type}
            disabled={busy}
            onChange={setType}
          />
        ) : (
          <LabelSelect
            label="PTO status"
            labels={statusFilterLabels}
            value={status}
            disabled={busy}
            onChange={setStatus}
          />
        )}
        {kind === "availability" && (
          <LabelSelect
            label="New entry type"
            labels={availabilityLabels}
            value={newType}
            onChange={setNewType}
            disabled={busy}
          />
        )}
        <div className="toolbar-end">
          <button
            className="btn btn-primary"
            type="button"
            disabled={busy || dateRangeInvalid || employees.length === 0}
            onClick={() => choose(null)}
          >
            Add {kind === "availability" ? availabilityLabels[newType] : "PTO"}{" "}
            entry
          </button>
        </div>
      </div>
      {!draft && (
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={() => {
            setFeedback(null);
            entries.reload();
          }}
          reloadLabel="Reload entries"
        />
      )}
      {rows && !entries.stale && !entries.error && (offset > 0 || hasNext) && (
        <div className="toolbar">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || entries.loading || !offset}
            onClick={() => setPage({ filterKey, offset: offset - pageSize })}
          >
            Previous
          </button>
          <span role="status">
            {rows.length === 1
              ? `Entry ${offset + 1}`
              : `Entries ${offset + 1}–${offset + rows.length}`}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || entries.loading || !hasNext}
            onClick={() => setPage({ filterKey, offset: offset + pageSize })}
          >
            Next
          </button>
        </div>
      )}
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
                <th scope="col">Entry status</th>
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
                return (
                  <tr
                    key={row.id}
                    className={selected ? "is-selected" : undefined}
                    aria-current={selected ? "true" : undefined}
                  >
                    {showEmployee && <td>{name}</td>}
                    <td>
                      <span
                        className={
                          effectTags[
                            "entry_type" in row ? row.entry_type : row.status
                          ]
                        }
                      >
                        {label}
                      </span>
                    </td>
                    <td>
                      <span className="display">{row.start_date}</span> through{" "}
                      <span className="display">{row.end_date}</span>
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
                    <td>
                      {row.archived_at || row.active_status === "inactive" ? (
                        <RecordStatusTag record={row} />
                      ) : (
                        "Active"
                      )}
                    </td>
                    <td className="actions">
                      <button
                        className="btn btn-sm"
                        type="button"
                        disabled={busy}
                        onClick={() => choose(row)}
                      >
                        {row.archived_at ? "View" : "Edit"}
                        <span className="visually-hidden">
                          {" "}
                          {label} entry for {name}, {row.start_date} through{" "}
                          {row.end_date}
                        </span>
                      </button>
                      {!row.archived_at && (
                        <button
                          className="btn btn-sm"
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
      <EntryEditor editor={editor} employees={employees} />
    </section>
  );
});
