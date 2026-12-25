import { useMemo } from "react";
import { Link } from "react-router";
import { entryHours } from "../availability/intervalPreview";
import type { AttentionSummary } from "../lib/attentionSignals";
import type { PtoEntry } from "../lib/availabilityPto";
import { RecordFeedback } from "../RecordControls";
import {
  coworkersSentence,
  firstShiftHref,
  shiftsSentence,
} from "./requestText";
import type { useRequestChecks } from "./useRequestChecks";
import type { RequestRow, useRequestDecisions } from "./useRequestDecisions";
import { countWord, rangeText } from "./words";

/** The time off calendar at the request, which can be months from today. */
function calendarHref({ employee_id, start_date }: PtoEntry) {
  const query = new URLSearchParams({
    employee: employee_id,
    start: start_date,
  });
  return `/availability-pto?${query.toString()}`;
}

/** What was read as approved, corrected with what was decided since. */
function approvedNow(
  approved: readonly PtoEntry[] | null,
  rows: readonly RequestRow[],
) {
  if (!approved) return null;
  const here = new Set(rows.map((row) => row.entry.id));
  return [
    ...approved.filter((entry) => !here.has(entry.id)),
    ...rows.flatMap((row) => (row.status === "approved" ? row.entry : [])),
  ].sort((a, b) => a.start_date.localeCompare(b.start_date));
}

export function RequestCard({
  decisions,
  checkFor,
  onCheckNow,
  names,
  selectedKey,
  onDecide,
  onUndo,
  onReload,
}: {
  decisions: ReturnType<typeof useRequestDecisions>;
  checkFor: ReturnType<typeof useRequestChecks>["checkFor"];
  onCheckNow: ReturnType<typeof useRequestChecks>["checkNow"];
  names: AttentionSummary["staff"];
  selectedKey?: string | null | undefined;
  onDecide: (row: RequestRow, status: "approved" | "denied") => void;
  onUndo: (row: RequestRow) => void;
  onReload: () => void;
}) {
  const { rows, busy, feedback } = decisions;
  const effects = useMemo(
    () =>
      new Map(
        rows.map((row) => {
          const check = checkFor(row.entry);
          const { entry, status } = row;
          if (status === "denied") return [entry.id, "Denied."];
          if (status === "approved")
            return [
              entry.id,
              !check || check === "skipped"
                ? "Approved. Checking the schedule…"
                : check.shifts?.length === 0
                  ? "Approved."
                  : `Approved. ${shiftsSentence(entry, check.shifts, true)}`,
            ];
          if (check === "skipped")
            return [entry.id, "Not checked. Look at the calendar first."];
          return [
            entry.id,
            check
              ? [
                  shiftsSentence(entry, check.shifts, false),
                  coworkersSentence(
                    entry,
                    approvedNow(check.approved, rows),
                    names,
                  ),
                ].join(" ")
              : "Checking the schedule…",
          ];
        }),
      ),
    [rows, checkFor, names],
  );
  if (!rows.length && !feedback) return null;
  const waiting = rows.filter((row) => row.status === "requested");
  const people = new Set(waiting.map((row) => row.entry.employee_id)).size;
  const hasConflicts = waiting.some((row) => {
    const c = checkFor(row.entry);
    return c && c !== "skipped" && (c.shifts?.length ?? 0) > 0;
  });
  return (
    <section
      className={`inbox-card${hasConflicts ? " is-tier-warn" : ""}`}
      aria-labelledby="inbox-requests"
    >
      <h3 id="inbox-requests">
        {waiting.length === 0
          ? "Time off"
          : people === waiting.length
            ? `${countWord(people)} ${people === 1 ? "person" : "people"} asked for time off`
            : `${countWord(waiting.length)} requests for time off`}
      </h3>
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        onReload={onReload}
        reloadLabel="Reload the requests"
      />
      {rows.map((row) => {
        const { entry, employeeName, status } = row;
        const decided = status !== "requested";
        const dates = rangeText(entry.start_date, entry.end_date);
        const check = checkFor(entry);
        const shiftCount =
          check && check !== "skipped" ? (check.shifts?.length ?? null) : null;
        const toMove =
          status === "approved" && check && check !== "skipped"
            ? firstShiftHref(check.shifts ?? [])
            : null;
        const noteText = entry.notes?.trim() ?? "";
        const about = `${employeeName}, ${dates}`;
        return (
          <div
            key={entry.id}
            className={`inbox-row${decided ? " is-decided" : ""}${selectedKey === `request:${entry.id}` ? " is-selected" : ""}`}
            data-inbox-row={`request:${entry.id}`}
            role="group"
            aria-label={about}
            tabIndex={-1}
          >
            <div className="inbox-row-text">
              <div className="inbox-row-titleline">
                <p>
                  <Link
                    className="inbox-name"
                    to={calendarHref(entry)}
                    title="Show on the time off calendar"
                    data-inbox-open
                  >
                    {employeeName}
                  </Link>{" "}
                  <span>
                    {dates}
                    {entry.is_full_day ? "" : `, ${entryHours(entry)}`}
                  </span>
                </p>
                {!decided && shiftCount !== null && (
                  <span
                    className={`tag ${shiftCount > 0 ? "tag-warn" : "tag-ok"}`}
                  >
                    {shiftCount > 0
                      ? `${shiftCount} ${shiftCount === 1 ? "shift" : "shifts"} to move`
                      : "Clean"}
                  </span>
                )}
                {!decided && check === "skipped" && (
                  <button
                    type="button"
                    className="btn btn-sm btn-quiet"
                    onClick={() => onCheckNow(entry)}
                  >
                    Check impact
                  </button>
                )}
              </div>
              <small>
                {effects.get(entry.id)}{" "}
                {toMove && <Link to={toMove}>Open the schedule</Link>}
              </small>
              {noteText && <p className="inbox-note">Note: {noteText}</p>}
            </div>
            <div className="inbox-row-actions">
              {decided ? (
                <button
                  type="button"
                  className="btn btn-quiet"
                  aria-label={`Undo ${status === "approved" ? "approving" : "denying"} time off for ${about}`}
                  title="Undo (Z undoes the last one)"
                  aria-disabled={busy}
                  data-inbox-undo
                  onClick={() => {
                    if (!busy) onUndo(row);
                  }}
                >
                  Undo
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Deny time off for ${about}`}
                    aria-keyshortcuts="d"
                    title="Deny (D)"
                    aria-disabled={busy}
                    onClick={() => {
                      if (!busy) onDecide(row, "denied");
                    }}
                  >
                    Deny
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    aria-label={`Approve time off for ${about}`}
                    aria-keyshortcuts="a"
                    title="Approve (A)"
                    aria-disabled={busy}
                    onClick={() => {
                      if (!busy) onDecide(row, "approved");
                    }}
                  >
                    Approve
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
