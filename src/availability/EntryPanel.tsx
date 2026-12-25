import {
  memo,
  useEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { useLocation } from "react-router";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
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
  type PtoEntry,
  type PtoStatus,
} from "../lib/availabilityPto";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { positionLabel } from "../lib/board";
import type { Employee } from "../lib/employees";
import { displayFriendlyDate } from "../lib/localDate";
import { isActive } from "../lib/records";
import { plural } from "../lib/text";
import { rangeText } from "../inbox/words";
import { useAnnouncement } from "../lib/announce";
import {
  Confirmation,
  HowItWorks,
  LoadError,
  RecordFeedback,
} from "../RecordControls";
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
  // Previous and Next keep the range they leave, so the pager, and focus on it,
  // stay in place while the next page loads.
  const [page, setPage] = useState({ filterKey, offset: 0, leaving: "" });
  if (page.filterKey !== filterKey)
    setPage({ filterKey, offset: 0, leaving: "" });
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
    setPage({
      filterKey,
      offset: Math.max(0, offset - pageSize),
      leaving: page.leaving,
    });
  useOtherScreenChanges(entries.reload);
  const [edited, setEdited] = useState<Entry | null>(null);
  const [checkingApproveId, setCheckingApproveId] = useState<string | null>(
    null,
  );
  const [approveWarning, setApproveWarning] = useState<{
    row: PtoEntry;
    employeeName: string;
    shifts: readonly {
      id: string;
      actual_start_datetime: string;
      position_name_snapshot: string;
      position_display_snapshot: string | null;
      position_seed_key_snapshot: string | null;
      coverage_required_count_snapshot: number;
      coverage_slot_index_snapshot: number;
    }[];
  } | null>(null);
  const editor = useEntryEditor((entry) => {
    if (entry) setEdited(entry);
    entries.reload();
  });
  const { draft, busy, feedback, setFeedback, setConfirmation } = editor;
  const decision = usePtoDecision(editor.run, entries.reload);
  async function approveWithCheck(row: PtoEntry, name: string) {
    setCheckingApproveId(row.id);
    try {
      const review = readCommandResult(
        await desktopInvoke<{
          shifts: {
            id: string;
            actual_start_datetime: string;
            position_name_snapshot: string;
            position_display_snapshot: string | null;
            position_seed_key_snapshot: string | null;
            coverage_required_count_snapshot: number;
            coverage_slot_index_snapshot: number;
          }[];
        }>("get_pto_impact", {
          request: { ...entryData(row), status: "approved", notes: null },
          editedId: row.id,
        }),
      );
      if (review.shifts.length > 0) {
        setApproveWarning({ row, employeeName: name, shifts: review.shifts });
        return;
      }
      decision.decide(row, "approved", name, null);
    } catch {
      // If impact lookup fails, open the full review drawer so conflicts stay visible.
      choose(row);
    } finally {
      setCheckingApproveId(null);
    }
  }
  const lastDecision = decision.last;
  // Once the editor changes the entry again, the decision can't be undone.
  if (
    lastDecision &&
    edited?.id === lastDecision.entry.id &&
    edited.revision > lastDecision.entry.revision
  )
    decision.dismiss();
  // A dialog opened over the editor, such as the Inbox, can link to this same
  // page. As on the timeline, the editor was for the view before the link, so
  // it closes, unless a save still has to show its result there.
  const { search } = useLocation();
  const [lastSearch, setLastSearch] = useState(search);
  if (search !== lastSearch) {
    setLastSearch(search);
    if (!busy) {
      if (draft) editor.close();
      setConfirmation(null);
    }
  }
  // No success message: the Undo row says what was decided.
  useAnnouncement(
    lastDecision
      ? `${lastDecision.action === "approved" ? "Approved" : "Denied"} time off for ${lastDecision.employeeName}.`
      : "",
    "polite",
    lastDecision,
  );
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
  const tableBody = useRef<HTMLTableSectionElement>(null);
  const pressed = useRef<{
    button: HTMLButtonElement;
    entryId: string;
    index: number;
  } | null>(null);
  // Approve, Deny, Undo and Dismiss disappear once used, which would drop
  // keyboard focus. The Edit button of the same row keeps the user's place, or
  // of the row now there if a filter hides the decided one. A second Enter on
  // Edit can't decide another request or undo this one.
  useEffect(() => {
    const press = pressed.current;
    if (!press || busy || entries.loading) return;
    pressed.current = null;
    if (document.activeElement !== document.body) return;
    if (press.button.isConnected || feedback?.failed) {
      // Don't scroll the error away. A failed Undo also removes its button.
      const target = press.button.isConnected ? press.button : heading.current;
      target?.focus({ preventScroll: true });
      return;
    }
    const shown = tableBody.current?.rows;
    const found =
      entries.data?.findIndex((row) => row.id === press.entryId) ?? -1;
    const index =
      found < 0 ? Math.min(press.index, (shown?.length ?? 0) - 1) : found;
    const edit =
      shown?.[index]?.querySelector<HTMLElement>("[data-edit-entry]");
    (edit ?? heading.current)?.focus();
  }, [busy, entries.loading, entries.data, lastDecision, feedback]);
  /** `index` is the row's position, or -1 from the Undo bar. */
  function rememberPress(
    e: MouseEvent<HTMLButtonElement>,
    entryId: string,
    index: number,
  ) {
    // Only a click made from the keyboard has a click count of 0. Mouse users
    // keep their place.
    pressed.current =
      e.detail === 0 ? { button: e.currentTarget, entryId, index } : null;
  }
  const title = kind === "availability" ? "Availability" : "Time off";
  const noun = kind === "availability" ? "availability" : "time off";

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
  const pageRange =
    !rows || entries.stale || entries.error || !(offset > 0 || hasNext)
      ? ""
      : rows.length === 1
        ? `Entry ${offset + 1}`
        : `Entries ${offset + 1}–${offset + rows.length}`;
  useAnnouncement(pageRange);
  const loadingText =
    !dateRangeInvalid && !entries.error && (!rows || entries.stale)
      ? `Loading ${noun} entries…`
      : "";
  useAnnouncement(loadingText);
  const pagerText = pageRange || (loadingText && page.leaving);
  const canPage = !busy && !entries.loading;
  const turnPage = (by: number) =>
    setPage({ filterKey, offset: offset + by, leaving: pageRange });
  const paginationBar = pagerText ? (
    <div className="toolbar avail-pager">
      <button
        type="button"
        className="btn btn-sm"
        // Stays focusable while loading and at either end, so focus is kept.
        aria-disabled={!canPage || !offset}
        onClick={() => canPage && offset > 0 && turnPage(-pageSize)}
      >
        Previous
      </button>
      <span className="display">{pagerText}</span>
      <button
        type="button"
        className="btn btn-sm"
        aria-disabled={!canPage || !hasNext}
        onClick={() => canPage && hasNext && turnPage(pageSize)}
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
            : "What Requested, Approved, Denied and Canceled mean"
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
              Unavailable, hard blocks, and approved time off always override
              available and preferred times.
            </p>
          </>
        ) : (
          <p>
            <strong>Requested</strong> warns when assigning a shift.{" "}
            <strong>Approved</strong> blocks overlapping shifts.{" "}
            <strong>Denied</strong> and <strong>Canceled</strong> don&rsquo;t
            affect scheduling. Entry status (Active/Inactive) is separate from
            approval.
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
            aria-label="Filter by approval"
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
              : "Add time off"}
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
      {lastDecision && (
        <div className="avail-undo-bar">
          <span>
            {lastDecision.action === "approved" ? "Approved" : "Denied"} time
            off for <strong>{lastDecision.employeeName}</strong> (
            {rangeText(
              lastDecision.entry.start_date,
              lastDecision.entry.end_date,
            )}
            ).
          </span>
          <div className="cluster" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={(e) => {
                rememberPress(e, lastDecision.entry.id, -1);
                decision.undo();
              }}
            >
              Undo
            </button>
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              disabled={busy}
              onClick={(e) => {
                rememberPress(e, lastDecision.entry.id, -1);
                decision.dismiss();
              }}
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
        <p className="status-line">{loadingText}</p>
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
                  {kind === "availability" ? "Type" : "Approval"}
                </th>
                <th scope="col">Dates</th>
                <th scope="col">Time</th>
                <th scope="col" className="actions">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody ref={tableBody}>
              {rows.map((row, index) => {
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
                          {displayFriendlyDate(row.start_date)}
                        </span>
                      ) : (
                        <>
                          <span className="display">
                            {displayFriendlyDate(row.start_date)}
                          </span>{" "}
                          –{" "}
                          <span className="display">
                            {displayFriendlyDate(row.end_date)}
                          </span>
                        </>
                      )}
                    </td>
                    <td>
                      {row.is_full_day ? (
                        <span className="avail-all-day">All day</span>
                      ) : (
                        <span className="cluster avail-window">
                          <span className="display">
                            {row.start_time}–{row.end_time}
                          </span>
                          {overnight && <span className="tag">Overnight</span>}
                        </span>
                      )}
                    </td>
                    <td className="actions">
                      {canQuickTriage && (
                        <>
                          <button
                            className="btn btn-sm btn-primary"
                            type="button"
                            disabled={busy || checkingApproveId !== null}
                            onClick={(e) => {
                              rememberPress(e, row.id, index);
                              void approveWithCheck(row, name);
                            }}
                          >
                            {checkingApproveId === row.id
                              ? "Checking…"
                              : "Approve"}
                            <span className="visually-hidden">
                              {" "}
                              time off for {name}
                            </span>
                          </button>
                          <button
                            className="btn btn-sm"
                            type="button"
                            disabled={busy}
                            onClick={(e) => {
                              rememberPress(e, row.id, index);
                              decision.decide(row, "denied", name, null);
                            }}
                          >
                            Deny
                            <span className="visually-hidden">
                              {" "}
                              time off for {name}
                            </span>
                          </button>
                        </>
                      )}
                      <button
                        className="btn btn-sm"
                        type="button"
                        data-edit-entry
                        disabled={busy}
                        onClick={() => choose(row)}
                      >
                        {row.archived_at ? "View" : "Edit"}
                        <span className="visually-hidden">
                          {" "}
                          {label} entry for {name},{" "}
                          {rangeText(row.start_date, row.end_date)}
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
      {approveWarning && (
        <Confirmation
          title={`Approve time off with ${plural(approveWarning.shifts.length, "scheduled shift")}?`}
          confirmLabel="Approve anyway"
          busyLabel="Approving…"
          busy={busy}
          onConfirm={() => {
            const target = approveWarning;
            setApproveWarning(null);
            decision.decide(target.row, "approved", target.employeeName, null);
          }}
          onCancel={() => setApproveWarning(null)}
        >
          <p>
            <strong>{approveWarning.employeeName}</strong> is currently
            scheduled on{" "}
            {plural(approveWarning.shifts.length, "overlapping shift")}:{" "}
            {approveWarning.shifts
              .slice(0, 4)
              .map(
                (s) =>
                  `${displayFriendlyDate(s.actual_start_datetime.slice(0, 10))} (${positionLabel(s)})`,
              )
              .join(", ")}
            {approveWarning.shifts.length > 4
              ? ` and ${approveWarning.shifts.length - 4} more`
              : ""}
            . You will need to cover those shifts on the board.
          </p>
        </Confirmation>
      )}
    </section>
  );
});
