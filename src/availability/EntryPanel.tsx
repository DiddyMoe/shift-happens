import { memo, useMemo, useEffect, useId, useRef, useState } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { LabelSelect } from "../employees/LabelSelect";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { trapDialogFocus } from "../lib/dialogFocus";
import {
  archiveEntry,
  availabilityLabels,
  entryData,
  getEntry,
  listAvailability,
  listPto,
  ptoLabels,
  saveEntry,
  type AvailabilityType,
  type Entry,
  type EntryData,
  type EntryDraft,
  type Occurrence,
  type EntryFilters,
  type PtoStatus,
} from "../lib/availabilityPto";
import type { Employee } from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import {
  Confirmation,
  HowItWorks,
  LoadError,
  RecordFeedback,
} from "../RecordControls";
import { entryHours } from "./intervalPreview";
import { EntryForm } from "./EntryForm";

const typeFilterLabels = { "": "All types", ...availabilityLabels };
const statusFilterLabels = { "": "All statuses", ...ptoLabels };
// Tags follow scheduling effect: ok supplies coverage, plain is a soft
// preference, warn is a soft avoidance, danger prohibits overlapping work, and
// muted has no scheduling effect.
const effectTags: Record<AvailabilityType | PtoStatus, string> = {
  available: "tag tag-ok",
  preferred: "tag",
  unavailable: "tag tag-danger",
  hard_block: "tag tag-danger",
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
  if (
    offset &&
    !entries.stale &&
    !entries.loading &&
    !entries.error &&
    entries.data?.length === 0
  )
    setPage({ filterKey, offset: Math.max(0, offset - pageSize) });
  useOtherScreenChanges(entries.reload);
  const [draft, setDraft] = useState<{
    row: Entry | null;
    data: EntryDraft;
  } | null>(null);
  // Changes only when a different entry is opened, not when one is saved.
  const [formKey, setFormKey] = useState(0);
  const [reading, setReading] = useState(false);
  const mutation = useRecordMutation();
  const { feedback, setFeedback, run } = mutation;
  const busy = mutation.busy || reading;
  const [confirmation, setConfirmation] = useState<Entry | null>(null);
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const formHeading = useRef<HTMLHeadingElement>(null);
  const closeRequest = useRef<(() => void) | null>(null);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const title = kind === "availability" ? "Availability" : "Time off (PTO)";
  const noun = kind === "availability" ? "availability" : "PTO";

  useEffect(() => {
    const modal = drawerRef.current;
    if (!modal) return;
    if (draft && !modal.open) modal.showModal();
    else if (!draft && modal.open) modal.close();
  }, [draft]);
  const names = useMemo(
    () => new Map(employees.map((e) => [e.id, e.display_name])),
    [employees],
  );
  const employeeName = (id: string) => names.get(id) ?? "Employee unavailable";

  function choose(row: Entry | null) {
    const data: EntryData = {
      employee_id: defaultEmployeeId,
      start_date: filters.start_date ?? "",
      end_date: filters.end_date ?? filters.start_date ?? "",
      is_full_day: true,
      start_time: null,
      end_time: null,
      active_status: "active",
      notes: null,
    };
    setDraft({
      row,
      data: row
        ? entryData(row)
        : kind === "availability"
          ? { ...data, entry_type: newType }
          : { ...data, status: "requested" },
    });
    setFormKey((k) => k + 1);
    setFeedback(null);
  }
  function show(row: Entry) {
    setDraft({ row, data: entryData(row) });
    entries.reload();
  }
  function close() {
    setDraft(null);
    setFeedback(null);
    focusAfterRender(() => heading.current);
  }
  function save(
    data: EntryDraft,
    dates?: readonly string[],
    following?: readonly Occurrence[],
  ) {
    const row = draft?.row ?? null;
    void run(() => saveEntry(row, data, dates, following), {
      success: following
        ? `Updated availability for ${following.length} ${following.length === 1 ? "date" : "dates"}.`
        : dates
          ? `Saved availability for ${dates.length} ${dates.length === 1 ? "date" : "dates"}.`
          : `${title} entry saved.`,
      onSuccess: (saved) => {
        if (dates || following) {
          close();
          entries.reload();
          return;
        }
        show(saved);
        focusAfterRender(() => formHeading.current, true);
      },
    });
  }
  function archive(row: Entry) {
    void run(() => archiveEntry(row), {
      success: `${title} entry archived.`,
      onSuccess: () => {
        setConfirmation(null);
        setDraft(null);
        entries.reload();
        focusAfterRender(() => heading.current);
      },
      onFailure: () => setConfirmation(null),
    });
  }
  async function reload() {
    const row = draft?.row;
    if (!row) return;
    setReading(true);
    try {
      show(readCommandResult(await getEntry(row)));
      focusAfterRender(() => formHeading.current, true);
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

  const showEmployee = filters.employee_id === null;
  const rows = entries.data?.slice(0, pageSize) ?? null;
  const hasNext = (entries.data?.length ?? 0) > pageSize;
  return (
    <section className="avail-panel" aria-labelledby={titleId}>
      <h2 id={titleId} ref={heading} tabIndex={-1} className="visually-hidden">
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
      <dialog
        closedby="any"
        ref={drawerRef}
        className="sheet"
        aria-label={draft?.row ? `Edit ${noun} entry` : `New ${noun} entry`}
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
                  {draft.row ? `Edit ${noun} entry` : `New ${noun} entry`}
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
                  onReload={() => {
                    void reload();
                  }}
                />
              </div>
            )}
            <div className="sheet-body">
              <EntryForm
                key={formKey}
                noun={noun}
                row={draft.row}
                initial={draft.data}
                employees={employees}
                busy={busy}
                headingRef={formHeading}
                closeRequest={closeRequest}
                inDrawer
                onSave={save}
                onCancel={close}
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
          title={`Archive ${noun} entry?`}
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
            Archiving can&rsquo;t be undone. Past schedules keep their copy.
            {draft && " Any unsaved edits will be discarded."}
          </p>
        </Confirmation>
      )}
    </section>
  );
});
