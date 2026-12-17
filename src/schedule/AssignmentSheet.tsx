import { SwapPicker } from "./SwapPicker";
import { findDominoChains, type DominoChain } from "./dominoSwap";
import { capitalize, notesError } from "../lib/text";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { LoadError, RecordFeedback } from "../RecordControls";
import {
  CandidateRest,
  AnalysisDetails,
  DeferredAnalysis,
  Minimum,
} from "./CandidateAnalysis";
import { NotesInput } from "../components/RecordFields";
import {
  type AssignmentIndex,
  employeeLabel,
  positionWithSlot,
  boardShiftClock,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { shiftNameHasClock } from "../lib/shiftTime";
import { editorFindingLabels } from "../lib/editorText";
import { exclusionLabels, type GenerationWarning } from "../lib/generation";
import { displayLocalDate } from "../lib/localDate";
import { displayLocalDateTime } from "../lib/localDateTime";
import { useAnnouncement } from "../lib/announce";
import type { Feedback } from "../lib/recordFeedback";
import type {
  Candidate,
  Candidates,
  EditorAction,
} from "../lib/scheduleEditor";
import {
  computeCandidateRestContext,
  prepareRestCalculation,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { employmentShortLabels, type Employee } from "../lib/employees";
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

function candidateFitSummary(c: Candidate, employee?: Employee) {
  const hours = {
    before: Math.max(0, c.weekly_paid_minutes - c.added_paid_minutes),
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
    // above the threshold can add at most what this shift adds for them.
    const label =
      c.weekly_overtime_minutes > 0
        ? `+${formatHours(Math.min(c.weekly_overtime_minutes, c.added_paid_minutes))} overtime`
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

/** Rest before or after the shift: free, overlapping, or short of the minimum. */
function RestChip({
  minutes,
  side,
  minimum,
}: {
  minutes: number | null;
  side: "before" | "after";
  minimum: number;
}) {
  const short = minutes !== null && minutes >= 0 && minutes < minimum;
  return (
    <span
      className={`cand-rest-chip${minutes !== null && minutes < 0 ? " is-danger" : short ? " is-warn" : ""}`}
    >
      {minutes === null
        ? `Free ${side}`
        : minutes < 0
          ? "Overlap"
          : `${short ? "▲ " : ""}${formatHours(minutes)} ${side}`}
    </span>
  );
}

type CandFilter = "all" | "eligible" | "requires_confirmation" | "blocked";

const CANDIDATE_PAGE_SIZE = 50;
const CHECKING_CANDIDATES = "Checking who can work this shift…";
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
  notesDisabled,
  onNotesChange,
  feedback,
  onEdit,
  onRemove,
  onReload,
  closeLabel,
  hideClose = false,
  onClose,
  generationWarnings,
  onSwap,
  onApplyDomino,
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
  /**
   * Blocks typing in the note. A save in progress does not: the note saves
   * itself while the manager is still typing.
   */
  notesDisabled: boolean;
  onNotesChange: (notes: string) => void;
  feedback: Feedback | null;
  onEdit: (action: EditorAction) => void;
  /** Removes a shift added to the draft. Coverage slots stay. */
  onRemove: () => void;
  onReload: () => void;
  closeLabel: string;
  hideClose?: boolean | undefined;
  onClose: () => void;
  generationWarnings?: readonly GenerationWarning[] | undefined;
  onSwap?: ((target: Assignment) => void) | undefined;
  onApplyDomino?: ((chain: DominoChain) => void) | undefined;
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
  const [candFilter, setCandFilter] = useState<CandFilter>("eligible");
  const [candLimit, setCandLimit] = useState(CANDIDATE_PAGE_SIZE);
  const [extraId, setExtraId] = useState("");
  const [sheetMode, setSheetMode] = useState<"assign" | "swap">("assign");
  const showCandidates =
    !readOnly && !row.locked && !(sheetMode === "swap" && onSwap);
  useAnnouncement(
    showCandidates && candidateLoading ? CHECKING_CANDIDATES : null,
  );
  const restCalc = useMemo(
    () => prepareRestCalculation(row, policy),
    [row, policy],
  );
  const noteEditRef = useRef(onEdit);
  useEffect(() => {
    noteEditRef.current = onEdit;
  });
  const notesDirty = notes !== savedNotes;
  const noteInvalid = Boolean(notesError(notes));
  // The text the autosave last sent for this shift. A save that failed is
  // not sent again until the manager changes the note.
  const lastSent = useRef<{ id: string; text: string } | null>(null);
  // Autosave shift notes after 650ms idle; Ctrl+Z undoes any saved note edit.
  useEffect(() => {
    if (!notesDirty) {
      lastSent.current = null;
      return;
    }
    if (readOnly || row.locked || disabled || noteInvalid) return;
    if (lastSent.current?.id === row.id && lastSent.current.text === notes)
      return;
    const timer = window.setTimeout(() => {
      lastSent.current = { id: row.id, text: notes };
      noteEditRef.current({ kind: "note", notes: notes || null });
    }, 650);
    return () => window.clearTimeout(timer);
  }, [
    notes,
    savedNotes,
    notesDirty,
    noteInvalid,
    readOnly,
    row.id,
    row.locked,
    disabled,
  ]);
  function resetCandidatePage() {
    onCandidateChange("");
    setExtraId("");
    setCandLimit(CANDIDATE_PAGE_SIZE);
  }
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

  const { employeesById, findStaffIds, byPerson } = roster;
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
      if (candFilter !== "all" && c.status !== candFilter) return false;
      return !matches || matches.has(c.employee_id);
    });
  }, [candSearch, candFilter, allCandidates, findStaffIds]);

  // A Minimums recommendation may be far down the list. Append just that
  // person until paging reaches them, keeping the row in place on collapse.
  const selectedIndex = useMemo(
    () =>
      candidateId
        ? filteredCandidates.findIndex((c) => c.employee_id === candidateId)
        : -1,
    [candidateId, filteredCandidates],
  );
  if (selectedIndex >= candLimit && extraId !== candidateId)
    setExtraId(candidateId);
  const visibleCandidates = useMemo(() => {
    const page = filteredCandidates.slice(0, candLimit);
    if (extraId && !page.some((c) => c.employee_id === extraId)) {
      const extra = filteredCandidates.find((c) => c.employee_id === extraId);
      if (extra) page.push(extra);
    }
    return page.map((candidate) => {
      const employee = employeesById.get(candidate.employee_id);
      const personShifts = byPerson.get(candidate.employee_id) ?? [];
      const rest =
        candidate.status !== "blocked"
          ? computeCandidateRestContext(
              candidate.employee_id,
              personShifts,
              restCalc,
            )
          : null;
      return {
        candidate,
        employee,
        fit: candidateFitSummary(candidate, employee),
        rest,
        totalShifts: personShifts.length,
      };
    });
  }, [
    filteredCandidates,
    candLimit,
    extraId,
    employeesById,
    byPerson,
    restCalc,
  ]);

  const dominoChains = useMemo(
    () =>
      !readOnly && !row.locked && counts.eligible <= 1
        ? findDominoChains(row, candidateRead, roster, policy, 2)
        : [],
    [readOnly, row, counts.eligible, candidateRead, roster, policy],
  );

  const added = row.coverage_item_id === null;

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
                {positionWithSlot(row)} · {row.shift_name_snapshot}
              </h2>
              {row.open_shift ? (
                <span className="tag tag-warn">Open</span>
              ) : (
                <span className="tag">{employeeLabel(row)}</span>
              )}
              {row.locked && <span className="tag">Locked</span>}
              {added && <span className="tag">Added</span>}
            </div>
            <p className="sheet-header-sub">
              {when.day} {when.date}
              {!shiftNameHasClock(
                row.shift_name_snapshot,
                row.actual_start_datetime.slice(11, 16),
                row.actual_end_datetime.slice(11, 16),
              )
                ? ` · ${boardShiftClock(row)}`
                : ""}{" "}
              ({formatHours(row.shift_paid_minutes_snapshot)} paid
              {row.shift_lunch_minutes_snapshot > 0
                ? `, ${formatHours(row.shift_lunch_minutes_snapshot)} lunch`
                : ""}
              ){row.shift_night_snapshot ? " · Night" : ""}
              {row.shift_recovery_snapshot ? " · Recovery" : ""}
            </p>
          </div>
          {!hideClose && (
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={onClose}
            >
              {closeLabel}
            </button>
          )}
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
                title={`Previous ${stepLabel}`}
              >
                <span aria-hidden="true">‹</span> Prev {stepLabel}
              </button>
              <span className="dock-step-count">{shiftIndexLabel}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={onNextShift}
                disabled={busy || !onNextShift}
                title={`Next ${stepLabel}`}
              >
                Next {stepLabel} <span aria-hidden="true">›</span>
              </button>
            </div>
          ) : (
            <span />
          )}

          {!readOnly && !row.locked && (
            <div className="cluster" style={{ gap: 4 }}>
              {added && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  disabled={disabled || notesDirty}
                  title={
                    notesDirty
                      ? "Save or discard the shift note first"
                      : undefined
                  }
                  onClick={onRemove}
                >
                  Remove shift
                </button>
              )}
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
          <div className="notice notice-info">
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
          <div className="notice notice-warn">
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
            <div className="sheet-mode-head">
              <h3>{sheetMode === "swap" ? "Swap shift" : "Assign someone"}</h3>
              {onSwap && (
                <div
                  className="segmented"
                  role="group"
                  aria-label="Assignment action mode"
                >
                  <button
                    type="button"
                    aria-pressed={sheetMode === "assign"}
                    onClick={() => setSheetMode("assign")}
                  >
                    Assign staff
                  </button>
                  <button
                    type="button"
                    aria-pressed={sheetMode === "swap"}
                    onClick={() => setSheetMode("swap")}
                  >
                    Swap shift
                  </button>
                </div>
              )}
            </div>
            {sheetMode === "swap" && onSwap ? (
              <SwapPicker
                row={row}
                roster={roster}
                policy={policy}
                disabled={disabled}
                onSwap={onSwap}
              />
            ) : (
              <>
                {candidateLoading && (
                  <p className="status-line">{CHECKING_CANDIDATES}</p>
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
                          className="segmented cand-filter-seg"
                          role="group"
                          aria-label="Filter candidates by eligibility"
                        >
                          {(
                            [
                              ["eligible", `Ready (${counts.eligible})`],
                              [
                                "requires_confirmation",
                                `Warn (${counts.warn})`,
                              ],
                              ["blocked", `Blocked (${counts.blocked})`],
                              ["all", `All (${counts.all})`],
                            ] as const
                          ).map(([val, label]) => (
                            <button
                              key={val}
                              type="button"
                              aria-pressed={candFilter === val}
                              onClick={() => {
                                resetCandidatePage();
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
                                resetCandidatePage();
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
                            ({
                              candidate: e,
                              employee: emp,
                              fit,
                              rest,
                              totalShifts,
                            }) => {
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
                                    onMouseEnter={() =>
                                      onPreview(e.employee_id)
                                    }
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
                                            employmentShortLabels[
                                              emp.employment_type
                                            ]}
                                          {` · ${totalShifts} sh`}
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
                                      {e.status !== "blocked" && (
                                        <span
                                          className="cand-hours-bar"
                                          aria-hidden="true"
                                        >
                                          <span
                                            className={`cand-hours-fill is-${e.weekly_overtime_minutes > 0 ? "danger" : fit.tone}`}
                                            style={{
                                              width: `${Math.min(100, Math.round((fit.after / Math.max(1, policy.weeklyOvertimeThresholdMinutes)) * 100))}%`,
                                            }}
                                          />
                                        </span>
                                      )}
                                      {rest && (
                                        <span
                                          className="cand-rest-strip"
                                          title="Rest window before and after this shift"
                                        >
                                          <RestChip
                                            minutes={rest.restBeforeMinutes}
                                            side="before"
                                            minimum={policy.minimumRestMinutes}
                                          />
                                          <span
                                            className="cand-rest-line"
                                            aria-hidden="true"
                                          />
                                          <RestChip
                                            minutes={rest.restAfterMinutes}
                                            side="after"
                                            minimum={policy.minimumRestMinutes}
                                          />
                                        </span>
                                      )}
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
                          {filteredCandidates.length >
                            visibleCandidates.length && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() =>
                                setCandLimit(
                                  (limit) => limit + CANDIDATE_PAGE_SIZE,
                                )
                              }
                            >
                              Show more staff ({visibleCandidates.length} of{" "}
                              {filteredCandidates.length} shown)
                            </button>
                          )}
                          {candFilter === "eligible" &&
                            counts.eligible === 0 &&
                            counts.warn > 0 && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => {
                                  resetCandidatePage();
                                  setCandFilter("requires_confirmation");
                                }}
                              >
                                View {counts.warn} with warnings ›
                              </button>
                            )}
                          {filteredCandidates.length === 0 &&
                            !(candFilter === "eligible" && counts.warn > 0) && (
                              <p className="muted">
                                No staff match the current filter.
                              </p>
                            )}
                        </div>
                        {dominoChains.length > 0 && onApplyDomino && (
                          <div
                            className="domino-section"
                            role="region"
                            aria-label="2-step domino swap suggestions"
                          >
                            <div className="domino-head">
                              <strong>Domino swap suggestions</strong>
                              <span className="fine-print">
                                2-step cover without overtime
                              </span>
                            </div>
                            {dominoChains.map((chain) => (
                              <div
                                key={chain.id}
                                className="domino-card"
                                onMouseEnter={() => onPreview(chain.empAId)}
                                onMouseLeave={() => onPreview("")}
                              >
                                <p className="domino-reason">{chain.reason}</p>
                                <ol className="domino-steps">
                                  <li>
                                    <strong>{chain.empBName}</strong> covers{" "}
                                    <span className="display">
                                      {displayLocalDate(
                                        chain.shiftA.schedule_date,
                                      )}
                                    </span>{" "}
                                    ({positionWithSlot(chain.shiftA)} ·{" "}
                                    {boardShiftClock(chain.shiftA)})
                                    <span className="domino-hours">
                                      {formatHours(chain.bWeeklyBefore)} →{" "}
                                      {formatHours(chain.bWeeklyAfter)}
                                    </span>
                                  </li>
                                  <li>
                                    <strong>{chain.empAName}</strong> takes this
                                    shift
                                    <span className="domino-hours">
                                      {formatHours(chain.aWeeklyBefore)} →{" "}
                                      {formatHours(chain.aWeeklyAfter)}
                                    </span>
                                  </li>
                                </ol>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-primary"
                                  disabled={disabled || busy}
                                  onClick={() => onApplyDomino(chain)}
                                >
                                  Apply 2-step chain
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        )}
        {!readOnly && row.locked && onSwap && (
          <p className="field-help sheet-locked-hint">
            Unlock this shift to reassign or swap it with another shift.
          </p>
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
              {added
                ? "Added to this draft"
                : `${row.coverage_slot_index_snapshot} of ${row.coverage_required_count_snapshot}`}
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

        {readOnly ? (
          notes.trim() ? (
            <div className="sheet-section">
              <h3>Shift notes</h3>
              <p className="literal-text">{notes}</p>
            </div>
          ) : null
        ) : (
          <div
            className="sheet-section"
            onBlur={() => {
              if (!row.locked && !disabled && notesDirty && !noteInvalid) {
                onEdit({ kind: "note", notes: notes || null });
              }
            }}
          >
            <div className="note-autosave-row">
              <strong style={{ fontSize: 13 }}>Shift notes</strong>
              <span
                className={`note-autosave-status${!notesDirty && savedNotes ? " is-saved" : ""}`}
                aria-live="polite"
              >
                {row.locked
                  ? notesDirty
                    ? "Unlock to save"
                    : "Locked"
                  : noteInvalid
                    ? "Too long to save"
                    : notesDirty
                      ? !busy && feedback?.failed
                        ? "Not saved"
                        : "Saving…"
                      : savedNotes
                        ? "✓ Saved · Ctrl+Z to undo"
                        : "Auto-saves"}
              </span>
            </div>
            <NotesInput
              label="Shift notes"
              rows={2}
              value={notes}
              disabled={notesDisabled || row.locked}
              onChange={onNotesChange}
            />
          </div>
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
