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
  names,
  onDecide,
  onUndo,
  onReload,
}: {
  decisions: ReturnType<typeof useRequestDecisions>;
  checkFor: ReturnType<typeof useRequestChecks>["checkFor"];
  names: AttentionSummary["staff"];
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
  return (
    <section className="inbox-card" aria-labelledby="inbox-requests">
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
        const check = status === "approved" ? checkFor(entry) : null;
        const toMove =
          check && check !== "skipped"
            ? firstShiftHref(check.shifts ?? [])
            : null;
        const about = `${employeeName}, ${dates}`;
        return (
          <div
            key={entry.id}
            className={`inbox-row${decided ? " is-decided" : ""}`}
            data-inbox-row={`request:${entry.id}`}
            role="group"
            aria-label={about}
            tabIndex={-1}
          >
            <div className="inbox-row-text">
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
              <small>
                {effects.get(entry.id)}{" "}
                {toMove && <Link to={toMove}>Open the schedule</Link>}
              </small>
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
