import { capitalize } from "../lib/text";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { LoadError, RecordFeedback } from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { NotesInput } from "../components/RecordFields";
import {
  type AssignmentIndex,
  employeeLabel,
  positionLabel,
  boardShiftClock,
  shiftClock,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { editorFindingLabels } from "../lib/editorText";
import { factEntries } from "../lib/findings";
import { exclusionLabels, type GenerationWarning } from "../lib/generation";
import { displayLocalDate, inclusiveEnd } from "../lib/localDate";
import { displayLocalDateTime } from "../lib/localDateTime";
import type { Feedback } from "../lib/recordFeedback";
import { getCandidates } from "../lib/scheduleEditor";
import type {
  Analysis,
  Candidate,
  Candidates,
  EditorAction,
  Finding,
  Projection,
} from "../lib/scheduleEditor";
import {
  computeCandidateRestContext,
  prepareRestCalculation,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import type { Employee } from "../lib/employees";
import type { Assignment } from "../lib/schedules";

const shortFindingLabels: Readonly<Record<string, string>> = {
  approved_pto_conflict: "Approved PTO",
  availability_hard_conflict: "Unavailable",
  explicit_availability_missing: "No availability",
  employee_restriction: "Restricted",
  shift_template_restriction: "Shift restricted",
  position_restriction: "Role restricted",
  day_capability_missing: "No day shifts",
  evening_capability_missing: "No eve shifts",
  night_capability_missing: "No night shifts",
  ortho_or_capability_missing: "No ORTHO/OR",
  weekend_capability_missing: "No weekends",
  holiday_capability_missing: "No holidays",
  maximum_paid_minutes_exceeded: "Max hours",
  candidate_eligibility_data_incomplete: "Incomplete rules",
  employee_ineligible: "Inactive",
  assignment_locked: "Locked",
  requested_pto_overlap: "Requested PTO",
  preferred_availability_not_met: "Outside pref",
  preferred_time_mismatch: "Pref mismatch",
  multiple_shifts_same_day: "2nd shift today",
  employee_assignment_overlap: "Shift overlap",
  max_consecutive_workdays: "Consecutive limit",
  projected_overtime: "Overtime",
  weekend_off_rotation: "Off-weekend",
  holiday_group_mismatch: "Other hol. group",
  weekday_availability_missing: "Needs avail",
  source_employee_minimum_shortfall_worsened: "Prev. min gap",
};

function candidateFitSummary(
  c: Candidate,
  row: Assignment,
  employee?: Employee,
) {
  const hours = {
    before: Math.max(
      0,
      c.weekly_paid_minutes - row.shift_paid_minutes_snapshot,
    ),
    after: c.weekly_paid_minutes,
  };
  const first = c.blockers[0] ?? c.warnings[0];
  const reason = first
    ? (shortFindingLabels[first.code] ??
      editorFindingLabels[first.code] ??
      first.code.replaceAll("_", " "))
    : "";
  if (c.status === "blocked")
    return { ...hours, label: reason || "Blocked", tone: "danger" };
  if (c.warnings.length || c.status === "requires_confirmation") {
    // The backend reports total overtime after assignment. Someone already
    // above the threshold can add at most this shift's paid minutes.
    const label =
      c.weekly_overtime_minutes > 0
        ? `+${formatHours(Math.min(c.weekly_overtime_minutes, row.shift_paid_minutes_snapshot))} overtime`
        : reason || "Review warnings";
    return {
      ...hours,
      label:
        label + (c.warnings.length > 1 ? ` +${c.warnings.length - 1}` : ""),
      tone: "warn",
    };
  }
  const min = c.minimum;
  if (min?.complete && min.required !== null) {
    const gap = min.required - min.after;
    const amount =
      min.metric === "paid_minutes"
        ? formatHours(gap)
        : `${gap} ${gap === 1 ? "shift" : "shifts"}`;
    return {
      ...hours,
      label: gap > 0 ? `${amount} under target` : "Meets target",
      tone: "ok",
    };
  }
  return {
    ...hours,
    label: employee?.employment_type === "prn" ? "Available (PRN)" : "Ready",
    tone: "ok",
  };
}

function CandidateRest({
  id,
  row,
  rows,
  policy,
}: {
  id: string;
  row: Assignment;
  rows: readonly Assignment[];
  policy: SchedulingPolicy;
}) {
  const {
    restBeforeMinutes: before,
    restAfterMinutes: after,
    workweekNightCount: nights,
    overlap,
    short,
  } = useMemo(
    () =>
      computeCandidateRestContext(
        id,
        rows,
        prepareRestCalculation(row, policy),
      ),
    [id, row, rows, policy],
  );
  return (
    <div className={`cand-rest${short || overlap ? " is-short" : ""}`}>
      <p>
        <strong>Rest</strong> ·{" "}
        {before === null
          ? "No earlier shift"
          : before < 0
            ? "Earlier shift overlaps"
            : formatHours(before) + " before"}{" "}
        ·{" "}
        {after === null
          ? "No later shift"
          : after < 0
            ? "Later shift overlaps"
            : formatHours(after) + " after"}
      </p>
      {short && (
        <p>
          Below {formatHours(policy.minimumRestMinutes)} rest. Manual
          assignments allow override.
        </p>
      )}
      <p>
        {nights} night {nights === 1 ? "shift" : "shifts"} this workweek
      </p>
    </div>
  );
}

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
      <strong>
        {source ? "After removing this shift" : "Minimum target"}:
      </strong>{" "}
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

function DeferredAnalysis({
  list,
  candidate,
  onReload,
}: {
  list: Candidates;
  candidate: Candidate;
  onReload: () => void;
}) {
  const { schedule_id, assignment_id, schedule_revision, assignment_revision } =
    list;
  const id = candidate.employee_id;
  const query = useCommandQuery(
    JSON.stringify([
      schedule_id,
      assignment_id,
      schedule_revision,
      assignment_revision,
      id,
    ]),
    () => getCandidates(schedule_id, assignment_id, id),
  );
  if (query.loading) return <p role="status">Loading rule details…</p>;
  if (query.error)
    return <LoadError message={query.error} onRetry={query.reload} />;
  const data = query.data;
  const full = data?.candidates[0];
  // PTO and restrictions can change independently of schedule revisions.
  const sameFindings = (a: readonly Finding[], b: readonly Finding[]) =>
    a.length === b.length &&
    a.every((f, i) => f.warning_id === b[i]?.warning_id);
  if (
    !full ||
    full.details_deferred ||
    full.employee_id !== id ||
    data?.schedule_id !== schedule_id ||
    data.assignment_id !== assignment_id ||
    data.schedule_revision !== schedule_revision ||
    data.assignment_revision !== assignment_revision ||
    !sameFindings(candidate.blockers, full.blockers) ||
    !sameFindings(candidate.warnings, full.warnings)
  ) {
    return (
      <LoadError
        message="The assignment or rules changed. Reload the schedule."
        onRetry={onReload}
      />
    );
  }
  return <AnalysisDetails value={full} />;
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
            {" ("}
            {formatHours(value.weekly_overtime_minutes)} OT total)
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

type CandFilter =
  "available" | "all" | "eligible" | "requires_confirmation" | "blocked";

const CANDIDATE_PAGE_SIZE = 50;
const SWAP_PAGE_SIZE = 24;

/** The contents of the assignment inspector (docked pane or modal drawer). */
export function AssignmentSheet({
  row,
  roster,
  policy,
  onAssignNext,
  savedNotes,
  readOnly,
  disabled,
  busy,
  candidateRead,
  candidateLoading,
  candidateError,
  candidateId,
  onCandidateChange,
  onPreview,
  candidate,
  notes,
  onNotesChange,
  feedback,
  onEdit,
  onReload,
  closeLabel,
  onClose,
  generationWarnings,
  onSwap,
  onPrevShift,
  onNextShift,
  shiftIndexLabel,
  stepNoun = "shift",
}: {
  row: Assignment;
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  onAssignNext?: (() => void) | undefined;
  savedNotes: string;
  readOnly: boolean;
  disabled: boolean;
  busy: boolean;
  candidateRead: Candidates | null;
  candidateLoading: boolean;
  candidateError: string;
  candidateId: string;
  onPreview: (id: string) => void;
  onCandidateChange: (id: string) => void;
  candidate: Candidate | undefined;
  notes: string;
  onNotesChange: (notes: string) => void;
  feedback: Feedback | null;
  onEdit: (action: EditorAction) => void;
  onReload: () => void;
  closeLabel: string;
  onClose: () => void;
  generationWarnings?: readonly GenerationWarning[] | undefined;
  onSwap?: ((target: Assignment) => void) | undefined;
  onPrevShift?: (() => void) | undefined;
  onNextShift?: (() => void) | undefined;
  shiftIndexLabel?: string | undefined;
  stepNoun?: "open" | "issue" | "shift" | undefined;
}) {
  const canCommit =
    candidate &&
    candidate.employee_id !== row.assigned_employee_id &&
    candidate.status !== "blocked";

  const [candSearch, setCandSearch] = useState("");
  const [candFilter, setCandFilter] = useState<CandFilter>("available");
  const [candLimit, setCandLimit] = useState(CANDIDATE_PAGE_SIZE);
  const [swapOpen, setSwapOpen] = useState(false);
  const [swapSearch, setSwapSearch] = useState("");
  const [swapLimit, setSwapLimit] = useState(SWAP_PAGE_SIZE);

  const when = {
    day: row.operational_day_label,
    date: displayLocalDate(row.schedule_date),
    start: displayLocalDateTime(row.actual_start_datetime),
    end: displayLocalDateTime(row.actual_end_datetime),
  };

  // Match open-shift explainability from the most recent auto-generation run.
  const openExplainability = useMemo(() => {
    if (
      !row.open_shift ||
      row.assignment_source !== "generated" ||
      !generationWarnings?.length
    )
      return null;
    const match = generationWarnings.find(
      (w) =>
        w.code === "open_shift_no_qualifying_candidate" &&
        w.context.slot?.schedule_date === row.schedule_date &&
        w.context.slot?.coverage_item_id === row.coverage_item_id &&
        w.context.slot?.slot_index === row.coverage_slot_index_snapshot,
    );
    const counts = match?.context.facts?.exclusion_counts;
    if (!counts || typeof counts !== "object" || Array.isArray(counts)) {
      return null;
    }
    const entries = Object.entries(counts)
      .filter(([, v]) => typeof v === "number" && v > 0)
      .map(([k, v]) => ({
        code: k,
        label: exclusionLabels[k] ?? k.replaceAll("_", " "),
        count: v as number,
      }))
      .sort((a, b) => b.count - a.count);
    return entries.length > 0 ? entries : null;
  }, [row, generationWarnings]);

  const { employeesById, findStaffIds, byPerson, rows: swapTargets } = roster;
  // Keeping the current employee is a no-op. Its analysis reports hours,
  // but it doesn't check eligibility and mustn't count as a replacement.
  const assigned = candidateRead?.candidates.find(
    (c) => c.employee_id === row.assigned_employee_id,
  );
  const allCandidates = useMemo(() => {
    const order = { eligible: 0, requires_confirmation: 1, blocked: 2 };
    return (candidateRead?.candidates ?? [])
      .filter((c) => c.employee_id !== row.assigned_employee_id)
      .sort((a, b) => order[a.status] - order[b.status]);
  }, [candidateRead, row.assigned_employee_id]);
  const counts = useMemo(() => {
    let eligible = 0;
    let warn = 0;
    let blocked = 0;
    for (const c of allCandidates) {
      if (c.status === "eligible") eligible += 1;
      else if (c.status === "requires_confirmation") warn += 1;
      else blocked += 1;
    }
    return { all: allCandidates.length, eligible, warn, blocked };
  }, [allCandidates]);

  const filteredCandidates = useMemo(() => {
    const matches = findStaffIds(candSearch);
    return allCandidates.filter((c) => {
      if (
        candFilter === "available"
          ? c.status === "blocked"
          : candFilter !== "all" && c.status !== candFilter
      )
        return false;
      return !matches || matches.has(c.employee_id);
    });
  }, [candSearch, candFilter, allCandidates, findStaffIds]);

  // A recommendation from Minimums can select a person beyond the first page.
  // Keep that row visible even after its analysis is collapsed.
  const selectedIndex = useMemo(
    () =>
      candidateId
        ? filteredCandidates.findIndex((c) => c.employee_id === candidateId)
        : -1,
    [candidateId, filteredCandidates],
  );
  if (selectedIndex >= candLimit) setCandLimit(selectedIndex + 1);

  const visibleCandidates = useMemo(
    () =>
      filteredCandidates.slice(0, candLimit).map((candidate) => {
        const employee = employeesById.get(candidate.employee_id);
        return {
          candidate,
          employee,
          fit: candidateFitSummary(candidate, row, employee),
        };
      }),
    [filteredCandidates, candLimit, employeesById, row],
  );

  const notesDirty = notes !== savedNotes;

  const filteredSwapTargets = useMemo(() => {
    if (!swapOpen || readOnly || row.locked) return [];
    const q = swapSearch.trim().toLowerCase();
    const staffIds = findStaffIds(swapSearch);
    const matches: Assignment[] = [];
    for (const other of swapTargets) {
      if (other.id === row.id || other.locked) continue;
      if (
        other.assigned_employee_id === row.assigned_employee_id &&
        other.open_shift === row.open_shift
      )
        continue;
      if (
        q &&
        !(
          other.assigned_employee_id &&
          staffIds?.has(other.assigned_employee_id)
        )
      ) {
        const label = other.open_shift ? "Open shift" : employeeLabel(other);
        const text = `${label} ${positionLabel(other)} ${other.schedule_date} ${shiftClock(other)} ${boardShiftClock(other)}`;
        if (!text.toLowerCase().includes(q)) continue;
      }
      matches.push(other);
      if (matches.length > swapLimit) break;
    }
    return matches;
  }, [
    swapOpen,
    swapTargets,
    swapSearch,
    swapLimit,
    readOnly,
    row,
    findStaffIds,
  ]);

  const stepLabel =
    stepNoun === "open"
      ? "open shift"
      : stepNoun === "issue"
        ? "flagged shift"
        : "shift";

  return (
    <>
      <div className="sheet-header-compact">
        <div className="sheet-header-top">
          <div style={{ minWidth: 0 }}>
            <div className="sheet-header-title-row">
              <h2 id="sheet-title">
                {row.position_display_snapshot ?? row.position_name_snapshot} ·{" "}
                {row.shift_name_snapshot}
              </h2>
              {row.open_shift ? (
                <span className="tag tag-warn">Open</span>
              ) : (
                <span className="tag">{employeeLabel(row)}</span>
              )}
              {row.locked && <span className="tag">Locked</span>}
            </div>
            <p className="sheet-header-sub">
              {when.day} {when.date} · {boardShiftClock(row)} (
              {formatHours(row.shift_paid_minutes_snapshot)} paid
              {row.shift_lunch_minutes_snapshot > 0
                ? `, ${formatHours(row.shift_lunch_minutes_snapshot)} lunch`
                : ""}
              ){row.shift_night_snapshot ? " · ☾ Night" : ""}
              {row.shift_recovery_snapshot ? " · Recovery" : ""}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            onClick={onClose}
          >
            {closeLabel}
          </button>
        </div>

        <div className="sheet-header-bar">
          {shiftIndexLabel ? (
            <div
              className="dock-stepper"
              role="group"
              aria-label={`Step ${stepLabel}s`}
            >
              <button
                type="button"
                className="btn btn-sm"
                onClick={onPrevShift}
                disabled={busy || !onPrevShift}
                aria-label={`Previous ${stepLabel}`}
                title={`Previous ${stepLabel}`}
              >
                ‹ Prev {stepLabel}
              </button>
              <span className="dock-step-count">{shiftIndexLabel}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={onNextShift}
                disabled={busy || !onNextShift}
                aria-label={`Next ${stepLabel}`}
                title={`Next ${stepLabel}`}
              >
                Next {stepLabel} ›
              </button>
            </div>
          ) : (
            <span />
          )}

          {!readOnly && !row.locked && (
            <div className="cluster" style={{ gap: 4 }}>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                disabled={disabled}
                onClick={() => onEdit({ kind: "lock" })}
                title="Lock shift (L)"
              >
                Lock
              </button>
            </div>
          )}
        </div>
      </div>

      {feedback && (
        <div className="sheet-feedback-pin">
          <RecordFeedback
            feedback={feedback}
            busy={busy}
            onReload={onReload}
            reloadLabel="Reload schedule"
          />
        </div>
      )}

      <div className="sheet-body">
        {row.locked && !readOnly && (
          <div className="notice notice-info" role="status">
            <p>
              This shift is locked. Unlock it to reassign someone, swap, mark it
              open, or edit its note.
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

        {openExplainability && (
          <div className="notice notice-warn" role="status">
            <strong>Why auto-scheduling left this open</strong>
            <ul className="open-explain-list">
              {openExplainability.map((item) => (
                <li key={item.code}>
                  <span>{item.label}</span>
                  <span className="tag">{item.count} staff</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {assigned && (
          <details className="sheet-section">
            <summary>
              Current assignment · {formatHours(assigned.weekly_paid_minutes)}{" "}
              this week
            </summary>
            <CandidateRest
              id={assigned.employee_id}
              row={row}
              rows={byPerson.get(assigned.employee_id) ?? []}
              policy={policy}
            />
            <AnalysisDetails value={assigned} />
            {candidateRead?.open.source_minimum && (
              <Minimum value={candidateRead.open.source_minimum} source />
            )}
          </details>
        )}

        {!readOnly && !row.locked && (
          <div
            className="sheet-section"
            style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}
          >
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
                {assigned && !allCandidates.length ? (
                  <p className="muted">No other active employees.</p>
                ) : !allCandidates.length ? (
                  <p className="muted">
                    No active employees. Add staff in{" "}
                    <Link to="/employees">Employees</Link>.
                  </p>
                ) : (
                  <>
                    <div
                      className="cand-filter-pills"
                      role="group"
                      aria-label="Filter candidates by eligibility"
                    >
                      {(
                        [
                          [
                            "available",
                            `Available (${counts.eligible + counts.warn})`,
                          ],
                          ["all", `All (${counts.all})`],
                          ["eligible", `Ready (${counts.eligible})`],
                          [
                            "requires_confirmation",
                            `Warnings (${counts.warn})`,
                          ],
                          ["blocked", `Blocked (${counts.blocked})`],
                        ] as const
                      ).map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          className="cand-filter-pill"
                          aria-pressed={candFilter === val}
                          onClick={() => {
                            onCandidateChange("");
                            setCandLimit(CANDIDATE_PAGE_SIZE);
                            setCandFilter(val);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {(allCandidates.length > 5 || candSearch !== "") && (
                      <div className="cand-search">
                        <input
                          type="search"
                          placeholder="Filter staff by name…"
                          aria-label="Filter staff by name"
                          value={candSearch}
                          onChange={(e) => {
                            onCandidateChange("");
                            setCandLimit(CANDIDATE_PAGE_SIZE);
                            setCandSearch(e.target.value);
                          }}
                        />
                      </div>
                    )}
                    <div
                      className="cand-list"
                      role="group"
                      aria-label="Staff candidates"
                    >
                      {visibleCandidates.map(
                        ({ candidate: e, employee: emp, fit }) => {
                          const isSelected = e.employee_id === candidateId;
                          const canAssignDirect =
                            e.status !== "blocked" &&
                            !disabled &&
                            !candidateLoading;
                          return (
                            <div
                              key={e.employee_id}
                              className={[
                                "cand-item",
                                isSelected ? "is-selected" : "",
                                e.status === "blocked" ? "is-blocked" : "",
                              ]
                                .filter(Boolean)
                                .join(" ")}
                            >
                              <div
                                className="cand-item-head"
                                onMouseEnter={() => onPreview(e.employee_id)}
                                onMouseLeave={() => onPreview("")}
                                onFocus={() => onPreview(e.employee_id)}
                                onBlur={() => onPreview("")}
                              >
                                <button
                                  type="button"
                                  aria-expanded={isSelected}
                                  className="cand-item-toggle"
                                  disabled={disabled || candidateLoading}
                                  onClick={() =>
                                    onCandidateChange(
                                      isSelected ? "" : e.employee_id,
                                    )
                                  }
                                >
                                  <span className="cand-name">
                                    <strong>{e.display_name}</strong>{" "}
                                    <small>
                                      {emp &&
                                        {
                                          full_time: "FT",
                                          part_time: "PT",
                                          prn: "PRN",
                                        }[emp.employment_type]}
                                    </small>
                                  </span>
                                  <span
                                    className="cand-hours"
                                    title="Workweek before and after"
                                  >
                                    {formatHours(fit.before)} →{" "}
                                    {formatHours(fit.after)}
                                  </span>
                                  <span
                                    className={`cand-reason-line is-${fit.tone}`}
                                    title={fit.label}
                                  >
                                    {fit.label}
                                  </span>
                                </button>
                                {canAssignDirect && (
                                  <button
                                    type="button"
                                    className="btn btn-sm cand-quick-assign"
                                    aria-label={
                                      e.status === "eligible"
                                        ? `Assign ${e.display_name} immediately`
                                        : `Review warnings and assign ${e.display_name}`
                                    }
                                    onClick={() =>
                                      onEdit({
                                        kind: "assign",
                                        employee_id: e.employee_id,
                                      })
                                    }
                                  >
                                    {e.status === "eligible"
                                      ? "Assign"
                                      : "Review…"}
                                  </button>
                                )}
                              </div>
                              {isSelected && (
                                <div className="cand-inline-analysis">
                                  <CandidateRest
                                    id={e.employee_id}
                                    row={row}
                                    rows={byPerson.get(e.employee_id) ?? []}
                                    policy={policy}
                                  />
                                  {e.details_deferred ? (
                                    <DeferredAnalysis
                                      list={candidateRead}
                                      candidate={e}
                                      onReload={onReload}
                                    />
                                  ) : (
                                    <AnalysisDetails value={e} />
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        },
                      )}
                      {filteredCandidates.length > candLimit && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            setCandLimit((limit) => limit + CANDIDATE_PAGE_SIZE)
                          }
                        >
                          Show more staff ({candLimit} of{" "}
                          {filteredCandidates.length} shown)
                        </button>
                      )}
                      {candFilter === "available" && counts.blocked > 0 && (
                        <button
                          type="button"
                          className="btn btn-sm btn-quiet"
                          onClick={() => {
                            onCandidateChange("");
                            setCandLimit(CANDIDATE_PAGE_SIZE);
                            setCandFilter("blocked");
                          }}
                        >
                          Blocked ({counts.blocked}) ›
                        </button>
                      )}
                      {filteredCandidates.length === 0 && (
                        <p className="muted">
                          No staff match the current filter.
                        </p>
                      )}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )}

        <details className="sheet-section">
          <summary>Shift &amp; coverage details</summary>
          <dl className="facts" style={{ marginTop: 8 }}>
            <dt>Assigned</dt>
            <dd>
              {row.assigned_employee_id ? (
                employeeLabel(row)
              ) : (
                <span className="tag tag-warn">Open shift</span>
              )}
            </dd>
            <dt>Starts</dt>
            <dd className="display">{when.start}</dd>
            <dt>Ends</dt>
            <dd className="display">{when.end}</dd>
            <dt>Category</dt>
            <dd>{capitalize(row.shift_category_snapshot)} shift</dd>
            <dt>Assignment source</dt>
            <dd>
              {row.assignment_source === "manual"
                ? "Manual"
                : row.manually_edited
                  ? "Generated · notes or lock edited"
                  : "Generated"}
            </dd>
            <dt>Shift slot</dt>
            <dd>
              {row.coverage_slot_index_snapshot} of{" "}
              {row.coverage_required_count_snapshot}
            </dd>
            <dt>Coverage</dt>
            <dd>
              {row.coverage_template_name_snapshot} (
              {capitalize(row.coverage_day_type_snapshot.replaceAll("_", " "))})
              {row.coverage_item_display_snapshot
                ? ` · ${row.coverage_item_display_snapshot}`
                : ""}
            </dd>
            {row.holiday_id && (
              <>
                <dt>Holiday</dt>
                <dd>
                  {row.holiday_name_snapshot}
                  {row.holiday_set_snapshot &&
                  row.holiday_set_snapshot !== "none"
                    ? ` (Set ${row.holiday_set_snapshot.toUpperCase()})`
                    : ""}
                </dd>
              </>
            )}
          </dl>
        </details>

        {!readOnly && !row.locked && onSwap && (
          <details
            className="sheet-section"
            onToggle={(event) => setSwapOpen(event.currentTarget.open)}
          >
            <summary>Swap with another shift</summary>
            <p className="field-help">
              Atomically trades staff between this shift and another shift on
              the board (evaluated together so no false overlap or overtime
              warnings fire). You can also drag one shift onto another on the
              board.
            </p>
            <div className="cand-search">
              <input
                type="search"
                placeholder="Search by staff, position, or date…"
                aria-label="Search shift to swap with"
                value={swapSearch}
                onChange={(e) => {
                  setSwapSearch(e.target.value);
                  setSwapLimit(SWAP_PAGE_SIZE);
                }}
              />
            </div>
            <div className="cand-list">
              {filteredSwapTargets.slice(0, swapLimit).map((other) => (
                <div key={other.id} className="cand-row-wrap">
                  <div className="cand-card" style={{ cursor: "default" }}>
                    <div className="cand-card-top">
                      <strong>
                        {other.open_shift ? "Open shift" : employeeLabel(other)}
                      </strong>
                      <span className="tag">{positionLabel(other)}</span>
                    </div>
                    <div className="cand-card-meta">
                      <span>{displayLocalDate(other.schedule_date)}</span>
                      <span>{boardShiftClock(other)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn cand-quick-assign"
                    disabled={disabled}
                    onClick={() => onSwap(other)}
                  >
                    Swap
                  </button>
                </div>
              ))}
              {filteredSwapTargets.length > swapLimit && (
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    setSwapLimit((limit) => limit + SWAP_PAGE_SIZE)
                  }
                >
                  Show more shifts
                </button>
              )}
              {filteredSwapTargets.length === 0 && (
                <p className="muted">No unlocked shifts match your search.</p>
              )}
            </div>
          </details>
        )}

        {readOnly ? (
          notes.trim() ? (
            <div className="sheet-section">
              <h3>Shift notes</h3>
              <p className="literal-text">{notes}</p>
            </div>
          ) : null
        ) : (
          <form
            className="sheet-section"
            onSubmit={(e) => {
              e.preventDefault();
              if (row.locked || !notesDirty) return;
              onEdit({ kind: "note", notes: notes || null });
            }}
          >
            <label>
              Shift notes
              <NotesInput
                label="Shift notes"
                rows={2}
                value={notes}
                disabled={disabled || row.locked}
                onChange={onNotesChange}
              />
            </label>
            <div className="cluster sheet-actions">
              <button
                className="btn btn-sm"
                disabled={disabled || row.locked || !notesDirty}
              >
                {notesDirty ? "Save note" : "Note saved"}
              </button>
              {notesDirty && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  disabled={disabled}
                  onClick={() => onNotesChange(savedNotes)}
                >
                  Discard note edits
                </button>
              )}
              {notesDirty && (
                <span className="field-help">
                  {row.locked
                    ? "This note is unsaved. Unlock the shift to save it."
                    : "Save before leaving this schedule or finalizing it."}
                </span>
              )}
            </div>
          </form>
        )}
      </div>
      {!readOnly && !row.locked && (!row.open_shift || canCommit) && (
        <div className="sheet-footer">
          {!row.open_shift && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={
                disabled ||
                candidateLoading ||
                !candidateRead ||
                candidateRead.open.status === "blocked"
              }
              onClick={() => onEdit({ kind: "open" })}
              title="Mark shift open (O)"
            >
              Mark open
            </button>
          )}

          {canCommit && (
            <>
              <button
                type="button"
                disabled={disabled || candidateLoading}
                aria-label={`${candidate.status === "eligible" ? "Assign" : "Review assignment for"} ${candidate.display_name}`}
                className={`btn btn-sm${onAssignNext && candidate.status === "eligible" ? "" : " btn-primary"}`}
                onClick={() =>
                  onEdit({ kind: "assign", employee_id: candidate.employee_id })
                }
              >
                {candidate.status === "eligible" ? "Assign" : "Review…"}
              </button>
              {onAssignNext && candidate.status === "eligible" && (
                <button
                  type="button"
                  disabled={disabled || candidateLoading || notesDirty}
                  title={
                    notesDirty
                      ? "Save the shift note before advancing"
                      : undefined
                  }
                  className="btn btn-sm btn-primary"
                  aria-label={`Assign ${candidate.display_name} and open next ${stepLabel}`}
                  onClick={onAssignNext}
                >
                  Assign &amp; next ›
                </button>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}
