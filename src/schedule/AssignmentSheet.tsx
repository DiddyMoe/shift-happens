import { useState } from "react";
import { Link } from "react-router";
import { LoadError, RecordFeedback } from "../RecordControls";
import { NOTES_PLACEHOLDER } from "../lib/appManifest";
import { editorFindingLabels } from "../lib/editorText";
import { formatHours } from "../lib/duration";
import { factEntries } from "../lib/findings";
import {
  addLocalDays,
  displayLocalDate,
  formatLocalDate,
  parseLocalDate,
} from "../lib/localDate";
import { displayLocalDateTime } from "../lib/localDateTime";
import type { Feedback } from "../lib/recordFeedback";
import type { Assignment } from "../lib/schedules";
import type {
  Analysis,
  Candidate,
  Candidates,
  EditorAction,
  Finding,
  Projection,
} from "../lib/scheduleEditor";

function inclusiveEnd(endExclusive: string | null): string | null {
  if (!endExclusive) return null;
  const parsed = parseLocalDate(endExclusive);
  if (!parsed.ok) return displayLocalDate(endExclusive);
  const last = addLocalDays(parsed.value, -1);
  return last.ok ? formatLocalDate(last.value) : displayLocalDate(endExclusive);
}

const capitalized = (text: string) =>
  text ? text.charAt(0).toUpperCase() + text.slice(1) : text;

export function Findings({
  findings,
  tone,
}: {
  findings: readonly Finding[];
  tone: "blocker" | "warning";
}) {
  return (
    <ul className={`finding-list is-${tone}`}>
      {findings.map((f) => (
        <li key={f.warning_id}>
          <strong>{editorFindingLabels[f.code] ?? f.code}</strong>
          <details>
            <summary>Rule details</summary>
            <dl className="facts">
              {factEntries(f.context).map(([label, text]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
          </details>
        </li>
      ))}
    </ul>
  );
}

export function Minimum({
  value,
  source = false,
}: {
  value: Projection | null;
  source?: boolean;
}) {
  if (!value) return null;
  const amount = (n: number) =>
    value.metric === "paid_minutes" ? formatHours(n) : String(n);
  const end = inclusiveEnd(value.period_end_exclusive);
  return (
    <p className="field-help">
      <strong>{source ? "Previous employee target" : "Minimum target"}:</strong>{" "}
      {amount(value.after)} of{" "}
      {value.required === null ? "no minimum" : amount(value.required)}
      {value.metric === "paid_minutes" ? " paid" : " shifts"} (
      {displayLocalDate(value.period_start)}
      {end ? ` to ${end}` : ""}).
      {value.complete
        ? ` Remaining gap: ${amount(value.shortfall_before)} → ${amount(value.shortfall_after)}.`
        : " Partial period — minimum is not enforced."}
    </p>
  );
}

function AnalysisDetails({ value }: { value: Analysis }) {
  const weekEnd = inclusiveEnd(value.workweek_end_exclusive);
  return (
    <div className="analysis">
      <div className="sheet-metrics">
        <div className="sheet-metric">
          <span className="sheet-metric-label">This workweek</span>
          <span className="sheet-metric-val">
            {formatHours(value.weekly_paid_minutes)}
            {value.weekly_overtime_minutes > 0
              ? ` (+${formatHours(value.weekly_overtime_minutes)} OT)`
              : " (0h OT)"}
          </span>
        </div>
        <div className="sheet-metric">
          <span className="sheet-metric-label">Schedule total</span>
          <span className="sheet-metric-val">
            {formatHours(value.projected_paid_minutes)} ·{" "}
            {value.projected_assignment_count}{" "}
            {value.projected_assignment_count === 1 ? "shift" : "shifts"}
          </span>
        </div>
      </div>
      {value.workweek_start && (
        <p className="field-help">
          Workweek {displayLocalDate(value.workweek_start)}
          {weekEnd ? ` to ${weekEnd}` : ""} (
          {value.workweek_complete ? "full week" : "partial week"}).
        </p>
      )}
      {value.source_paid_minutes !== null && (
        <p className="field-help">
          Previous employee after removal:{" "}
          {formatHours(value.source_paid_minutes)} across{" "}
          {value.source_assignment_count}{" "}
          {value.source_assignment_count === 1 ? "shift" : "shifts"}.
        </p>
      )}
      <Minimum value={value.minimum} />
      <Minimum value={value.source_minimum} source />
      <p className="fine-print">
        Totals, overtime, and minimums count this schedule only.
      </p>
      {value.blockers.length > 0 && (
        <>
          <h3>Cannot assign</h3>
          <Findings findings={value.blockers} tone="blocker" />
        </>
      )}
      {value.warnings.length > 0 && (
        <>
          <h3>Warnings to confirm</h3>
          <Findings findings={value.warnings} tone="warning" />
        </>
      )}
    </div>
  );
}

/** The contents of the assignment drawer for the selected shift. */
export function AssignmentSheet({
  row,
  readOnly,
  disabled,
  busy,
  candidateRead,
  candidateLoading,
  candidateError,
  candidateId,
  onCandidateChange,
  candidate,
  notes,
  onNotesChange,
  feedback,
  onEdit,
  onReload,
  closeLabel,
  onClose,
}: {
  row: Assignment;
  readOnly: boolean;
  disabled: boolean;
  busy: boolean;
  candidateRead: Candidates | null;
  candidateLoading: boolean;
  candidateError: string;
  candidateId: string;
  onCandidateChange: (id: string) => void;
  candidate: Candidate | undefined;
  notes: string;
  onNotesChange: (notes: string) => void;
  feedback: Feedback | null;
  onEdit: (action: EditorAction) => void;
  onReload: () => void;
  closeLabel: string;
  onClose: () => void;
}) {
  const [candSearch, setCandSearch] = useState("");
  const when = {
    day: row.operational_day_label,
    date: displayLocalDate(row.schedule_date),
    start: displayLocalDateTime(row.actual_start_datetime),
    end: displayLocalDateTime(row.actual_end_datetime),
  };
  const filteredCandidates = (candidateRead?.candidates ?? []).filter((c) => {
    const q = candSearch.trim().toLowerCase();
    return !q || c.display_name.toLowerCase().includes(q);
  });
  const alreadyAssigned =
    candidate !== undefined &&
    candidate.employee_id === row.assigned_employee_id;

  return (
    <>
      <div className="sheet-header">
        <div>
          <h2 id="sheet-title">
            {row.position_display_snapshot ?? row.position_name_snapshot} ·{" "}
            {row.shift_name_snapshot}
          </h2>
          <p className="sheet-when">
            {when.day} {when.date} ·{" "}
            {formatHours(row.shift_paid_minutes_snapshot)} paid
          </p>
        </div>
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          {closeLabel}
        </button>
      </div>
      <div className="sheet-body">
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={onReload}
          reloadLabel="Reload schedule"
        />

        {row.locked && !readOnly && (
          <div className="notice notice-info" role="status">
            <p>
              This shift is locked. Unlock it to reassign someone, mark it open,
              or edit its note.
            </p>
            <button
              type="button"
              className="btn btn-sm"
              disabled={disabled}
              onClick={() => onEdit({ kind: "unlock" })}
            >
              Unlock shift
            </button>
          </div>
        )}

        <div className="sheet-section">
          <dl className="facts">
            <dt>Assigned</dt>
            <dd>
              {row.employee_display_name_snapshot ?? (
                <span className="tag tag-warn">Open shift</span>
              )}
            </dd>
            <dt>Starts</dt>
            <dd className="display">{when.start}</dd>
            <dt>Ends</dt>
            <dd className="display">{when.end}</dd>
          </dl>

          <div className="sheet-chips">
            <span className="tag">
              {capitalized(row.shift_category_snapshot)} shift
            </span>
            {row.shift_night_snapshot && (
              <span className="tag">Night rules</span>
            )}
            {row.shift_recovery_snapshot && (
              <span className="tag">Recovery required</span>
            )}
            {row.shift_lunch_minutes_snapshot > 0 && (
              <span className="tag">
                {formatHours(row.shift_lunch_minutes_snapshot)} unpaid lunch
              </span>
            )}
            <span className="tag">
              {row.manually_edited ? "Edited manually" : "Generated"}
            </span>
          </div>

          <details className="sheet-more">
            <summary>Coverage &amp; shift details</summary>
            <dl className="facts">
              <dt>Shift slot</dt>
              <dd>
                {row.coverage_slot_index_snapshot} of{" "}
                {row.coverage_required_count_snapshot}
              </dd>
              <dt>Coverage</dt>
              <dd>
                {row.coverage_template_name_snapshot} (
                {capitalized(
                  row.coverage_day_type_snapshot.replaceAll("_", " "),
                )}
                )
                {row.coverage_item_display_snapshot
                  ? ` · ${row.coverage_item_display_snapshot}`
                  : ""}
              </dd>
              {row.holiday_id && (
                <>
                  <dt>Holiday</dt>
                  <dd>
                    {row.holiday_name_snapshot}
                    {row.holiday_set_snapshot
                      ? ` (Set ${row.holiday_set_snapshot.toUpperCase()})`
                      : ""}
                  </dd>
                </>
              )}
            </dl>
          </details>

          {!readOnly && (
            <div className="cluster sheet-actions">
              <button
                type="button"
                className="btn"
                disabled={disabled}
                onClick={() => onEdit({ kind: row.locked ? "unlock" : "lock" })}
              >
                {row.locked ? "Unlock shift" : "Lock shift"}
              </button>
              <button
                type="button"
                className="btn"
                disabled={
                  disabled ||
                  row.locked ||
                  row.open_shift ||
                  candidateLoading ||
                  !candidateRead ||
                  candidateRead.open.status === "blocked"
                }
                onClick={() => onEdit({ kind: "open" })}
              >
                Mark open
              </button>
            </div>
          )}
          {candidateRead?.open.source_minimum && (
            <Minimum value={candidateRead.open.source_minimum} source />
          )}
        </div>

        {!readOnly && (
          <div className="sheet-section">
            <h3>Assign someone</h3>
            {candidateLoading && (
              <p className="status-line" role="status">
                Checking who can work this shift…
              </p>
            )}
            {candidateError && (
              <LoadError message={candidateError} onRetry={onReload} />
            )}
            {candidateRead && (
              <>
                {candidateRead.candidates.length === 0 ? (
                  <p className="muted">
                    No active employees. Add staff in{" "}
                    <Link to="/employees">Employees</Link>.
                  </p>
                ) : (
                  <>
                    {candidateRead.candidates.length > 5 && (
                      <div className="cand-search">
                        <input
                          type="search"
                          placeholder="Filter staff by name…"
                          aria-label="Filter staff by name"
                          value={candSearch}
                          onChange={(e) => setCandSearch(e.target.value)}
                        />
                      </div>
                    )}
                    <div
                      className="cand-list"
                      role="listbox"
                      aria-label="Eligible staff"
                    >
                      {filteredCandidates.map((e) => {
                        const isSelected = e.employee_id === candidateId;
                        const isCurrent =
                          e.employee_id === row.assigned_employee_id;
                        const statusClass =
                          e.status === "eligible"
                            ? "tag-ok"
                            : e.status === "requires_confirmation"
                              ? "tag-warn"
                              : "tag-danger";
                        const statusLabel = isCurrent
                          ? "Assigned"
                          : e.status === "eligible"
                            ? "Available"
                            : e.status === "requires_confirmation"
                              ? `${e.warnings.length} ${e.warnings.length === 1 ? "warning" : "warnings"}`
                              : "Blocked";
                        return (
                          <button
                            key={e.employee_id}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            className={`cand-card${isSelected ? " is-selected" : ""}`}
                            disabled={
                              disabled || row.locked || candidateLoading
                            }
                            onClick={() => onCandidateChange(e.employee_id)}
                          >
                            <div className="cand-card-top">
                              <strong>{e.display_name}</strong>
                              <span className={`tag ${statusClass}`}>
                                {statusLabel}
                              </span>
                            </div>
                            <div className="cand-card-meta">
                              <span>
                                Week: {formatHours(e.weekly_paid_minutes)}
                                {e.weekly_overtime_minutes > 0
                                  ? ` (+${formatHours(e.weekly_overtime_minutes)} OT)`
                                  : ""}
                              </span>
                              <span>
                                Total: {formatHours(e.projected_paid_minutes)}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                      {filteredCandidates.length === 0 && (
                        <p className="muted">No staff match that name.</p>
                      )}
                    </div>
                  </>
                )}

                {candidate && (
                  <>
                    <AnalysisDetails value={candidate} />
                    <div className="cluster sheet-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={
                          disabled ||
                          row.locked ||
                          alreadyAssigned ||
                          candidate.status === "blocked"
                        }
                        onClick={() =>
                          onEdit({
                            kind: "assign",
                            employee_id: candidate.employee_id,
                          })
                        }
                      >
                        {alreadyAssigned
                          ? "Already assigned"
                          : candidate.status === "blocked"
                            ? "Cannot assign"
                            : `Assign ${candidate.display_name}`}
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )}

        <form
          className="sheet-section"
          onSubmit={(e) => {
            e.preventDefault();
            onEdit({ kind: "note", notes: notes || null });
          }}
        >
          <label>
            Shift notes
            <textarea
              value={notes}
              maxLength={4000}
              placeholder={NOTES_PLACEHOLDER}
              disabled={disabled || readOnly || row.locked}
              onChange={(e) => onNotesChange(e.target.value)}
            />
          </label>
          <div className="cluster sheet-actions">
            <button
              className="btn"
              disabled={disabled || readOnly || row.locked}
            >
              Save note
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
