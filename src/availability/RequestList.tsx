import type { ReactNode, Ref } from "react";
import { Link } from "react-router";
import type { RequestRow } from "../inbox/useRequestDecisions";
import { rangeText } from "../inbox/words";
import type { Feedback } from "../lib/recordFeedback";
import { LoadError, RecordFeedback } from "../RecordControls";
import { entryHours } from "./intervalPreview";

export type Answer = "approved" | "denied";

/** One card per request. An answered one stays, with its own Undo, until the
 * page closes. */
export function RequestList({
  listRef,
  titleRef,
  rows,
  loaded,
  error,
  onRetry,
  busy,
  feedback,
  onReload,
  effectOf,
  suggestionOf,
  onJumpWindow,
  onMoveWindow,
  scheduleHrefOf,
  selectedId,
  onSelect,
  onDecide,
  onUndo,
  onOpen,
  clear,
  onApproveClear,
  addButton,
}: {
  listRef: Ref<HTMLElement>;
  titleRef: Ref<HTMLHeadingElement>;
  rows: readonly RequestRow[];
  loaded: boolean;
  error: string;
  onRetry: () => void;
  busy: boolean;
  /** Only failures; the card itself says what was decided. */
  feedback: Feedback | null;
  onReload: () => void;
  /** What approving would do, or did. */
  effectOf: (row: RequestRow) => string;
  /** Nearest conflict-free alternative span when approving would overlap shifts or coworkers. */
  suggestionOf?: (
    row: RequestRow,
  ) => { start: string; end: string; label: string } | null;
  onJumpWindow?: (row: RequestRow, start: string) => void;
  onMoveWindow?: (row: RequestRow, start: string, end: string) => void;
  /** Where to move the shifts of an approved request, when there are any. */
  scheduleHrefOf: (row: RequestRow) => string | null;
  selectedId: string | null;
  onSelect: (row: RequestRow) => void;
  onDecide: (row: RequestRow, status: Answer) => void;
  onUndo: (row: RequestRow) => void;
  onOpen: (row: RequestRow) => void;
  /** How many requests can be approved together without moving a shift. */
  clear: number;
  onApproveClear: () => void;
  addButton: ReactNode;
}) {
  const waiting = rows.filter((row) => row.status === "requested").length;
  return (
    <aside
      ref={listRef}
      className="off-requests"
      aria-labelledby="off-requests-title"
    >
      <h2 id="off-requests-title" ref={titleRef} tabIndex={-1}>
        {waiting
          ? `${waiting} waiting for an answer`
          : !loaded
            ? "Requests"
            : rows.length
              ? "All answered"
              : "No requests waiting"}
      </h2>
      {error && <LoadError message={error} onRetry={onRetry} />}
      {!loaded && !error && <p className="off-quiet">Loading requests…</p>}
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        onReload={onReload}
        reloadLabel="Reload the requests"
      />
      {rows.length > 0 && (
        <ul>
          {rows.map((row) => {
            const { entry, employeeName, status } = row;
            const dates = rangeText(entry.start_date, entry.end_date);
            const about = `${employeeName}, ${dates}`;
            const href = scheduleHrefOf(row);
            const suggestion =
              status === "requested" ? (suggestionOf?.(row) ?? null) : null;
            const selected = entry.id === selectedId;
            return (
              <li
                key={entry.id}
                className={[
                  "off-card",
                  selected ? "is-selected" : "",
                  status === "requested" ? "" : "is-decided",
                ]
                  .filter(Boolean)
                  .join(" ")}
                data-request={entry.id}
              >
                <button
                  type="button"
                  className="off-card-name"
                  aria-pressed={selected}
                  aria-label={`Show ${about} in the calendar`}
                  title="Show in the calendar"
                  onClick={() => onSelect(row)}
                >
                  {employeeName}
                </button>
                <p className="off-card-dates">
                  {dates}
                  {!entry.is_full_day && `, ${entryHours(entry)}`}
                </p>
                <p className="off-card-effect">
                  {status !== "requested" && (
                    <b>
                      <span aria-hidden="true">
                        {status === "approved" ? "✓" : "✕"}
                      </span>{" "}
                      {status === "approved" ? "Approved." : "Denied."}
                    </b>
                  )}{" "}
                  {effectOf(row)}{" "}
                  {href && <Link to={href}>Open the schedule</Link>}
                </p>
                {suggestion && (
                  <div className="off-open-window-bar">
                    <button
                      type="button"
                      className="off-open-window-chip"
                      onClick={() => onJumpWindow?.(row, suggestion.start)}
                    >
                      <strong>Nearest open window:</strong> {suggestion.label}
                    </button>
                    {onMoveWindow && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-disabled={busy}
                        onClick={() => {
                          if (!busy)
                            onMoveWindow(row, suggestion.start, suggestion.end);
                        }}
                      >
                        Move here
                      </button>
                    )}
                  </div>
                )}
                <div className="off-card-actions">
                  {status === "requested" ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary"
                        aria-label={`Approve time off for ${about}`}
                        aria-disabled={busy}
                        data-approve
                        onClick={() => {
                          if (!busy) onDecide(row, "approved");
                        }}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="btn"
                        aria-label={`Deny time off for ${about}`}
                        aria-disabled={busy}
                        onClick={() => {
                          if (!busy) onDecide(row, "denied");
                        }}
                      >
                        Deny
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Undo ${status === "approved" ? "approving" : "denying"} time off for ${about}`}
                      aria-disabled={busy}
                      data-undo
                      onClick={() => {
                        if (!busy) onUndo(row);
                      }}
                    >
                      Undo
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-quiet"
                    aria-label={`Details of the request from ${about}`}
                    title="Reason, notes and who could cover"
                    aria-disabled={busy}
                    onClick={() => {
                      if (!busy) onOpen(row);
                    }}
                  >
                    Details
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {clear > 1 && (
        <button
          type="button"
          className="btn off-approve-clear"
          aria-disabled={busy}
          title="Requests with no shift to move and nobody else off"
          onClick={() => {
            if (!busy) onApproveClear();
          }}
        >
          Approve the {clear} with nothing to move
        </button>
      )}
      {addButton}
    </aside>
  );
}
