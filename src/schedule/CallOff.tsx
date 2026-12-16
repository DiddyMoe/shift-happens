import { useEffect, useMemo, useState } from "react";
import { LoadError } from "../RecordControls";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import {
  boardShiftClock,
  employeeLabel,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { editorFindingLabel } from "../lib/editorText";
import { displayLocalDate } from "../lib/localDate";
import {
  formatLocalDateTime,
  fromNativeDateTimeInput,
} from "../lib/localDateTime";
import type { Feedback } from "../lib/recordFeedback";
import type { EditorAction } from "../lib/scheduleEditor";
import {
  computeCandidateRestContext,
  prepareRestCalculation,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import type { Assignment, Schedule } from "../lib/schedules";
import { ReviewDialog } from "./ReviewDialog";

// The board groups shifts by operational date and position. A call-off
// follows the actual clock, including shifts starting on the next day.
function firstShift(shifts: readonly Assignment[] | undefined) {
  return shifts?.length
    ? shifts.reduce((first, shift) =>
        shift.actual_start_datetime < first.actual_start_datetime
          ? shift
          : first,
      )
    : undefined;
}

function restText(value: number | null, side: "before" | "after") {
  if (value === null) return `Free ${side}`;
  if (value < 0) return "Overlap";
  return `${formatHours(value)} ${side}`;
}

export interface CallOffFocus {
  readonly employeeId: string;
  readonly affectedIds: ReadonlySet<string>;
}

export function CallOff({
  candidateRefresh,
  initialShift,
  expectedEmployee,
  roster,
  schedule,
  policy,
  busy,
  docked = false,
  feedback,
  onEdit,
  onReload,
  onClose,
  onReview,
  onReopen,
  onFocusChange,
}: {
  candidateRefresh: number | null;
  initialShift: string;
  expectedEmployee: string | null;
  roster: AssignmentIndex;
  schedule: Schedule;
  policy: SchedulingPolicy;
  busy: boolean;
  docked?: boolean | undefined;
  feedback: Feedback | null;
  onEdit: (a: Assignment, action: EditorAction) => void;
  onReload: () => void;
  onClose: () => void;
  onReview: (a: Assignment) => void;
  onReopen: () => void;
  onFocusChange?: ((focus: CallOffFocus | null) => void) | undefined;
}) {
  const { byPerson, employeesById, findStaffIds, label } = roster;
  const staff = useMemo(() => {
    const options = [];
    for (const [id, shifts] of byPerson) {
      const first = shifts[0];
      if (!first) continue;
      const captured = employeeLabel(first);
      const profile = employeesById.get(id)?.display_name;
      const name =
        profile && profile !== captured ? `${profile} · ${captured}` : captured;
      options.push({ id, name });
    }
    return options.sort((a, b) => a.name.localeCompare(b.name));
  }, [byPerson, employeesById]);
  const [initial] = useState(() => roster.get(initialShift));
  // Only check the link on entry. Covering a shift here deliberately
  // changes its assignee while the original absence stays selected.
  const staleLink =
    initialShift &&
    (!initial?.assigned_employee_id ||
      (expectedEmployee !== null &&
        initial.assigned_employee_id !== expectedEmployee));
  const [absent, setAbsent] = useState(
    () =>
      staff.find(
        (p) => p.id === (initial?.assigned_employee_id ?? expectedEmployee),
      ) ?? staff[0],
  );
  const person = absent?.id ?? "";
  const [first] = useState(() => initial ?? firstShift(byPerson.get(person)));
  const [from, setFrom] = useState(
    first?.actual_start_datetime.slice(0, 16) ?? "",
  );
  const [to, setTo] = useState(first?.actual_end_datetime.slice(0, 16) ?? "");
  const [activePreset, setActivePreset] = useState<
    "shift" | "day" | "three_days" | "custom"
  >("shift");
  const [showCustomDates, setShowCustomDates] = useState(false);
  const [selected, setSelected] = useState(initialShift);
  const [replacementSearch, setReplacementSearch] = useState<{
    shiftId: string;
    text: string;
  } | null>(null);
  const [showBlocked, setShowBlocked] = useState(false);

  const start = fromNativeDateTimeInput(from);
  const end = fromNativeDateTimeInput(to);
  const startTime = start.ok ? formatLocalDateTime(start.value) : "";
  const endTime = end.ok ? formatLocalDateTime(end.value) : "";
  const valid = !!startTime && !!endTime && startTime < endTime;

  const affected = useMemo(
    () =>
      valid
        ? (byPerson.get(person) ?? [])
            .filter(
              (a) =>
                a.actual_start_datetime < endTime &&
                a.actual_end_datetime > startTime,
            )
            .sort((a, b) =>
              a.actual_start_datetime.localeCompare(b.actual_start_datetime),
            )
        : [],
    [valid, person, byPerson, endTime, startTime],
  );

  // Highlight the absent employee and their affected shifts live on the board.
  useEffect(() => {
    if (!onFocusChange) return;
    if (!person || staleLink) {
      onFocusChange(null);
      return;
    }
    onFocusChange({
      employeeId: person,
      affectedIds: new Set(affected.map((a) => a.id)),
    });
    return () => onFocusChange(null);
  }, [person, affected, staleLink, onFocusChange]);

  const target = staleLink
    ? undefined
    : (affected.find((a) => a.id === selected) ?? affected[0]);

  const search =
    replacementSearch && replacementSearch.shiftId === target?.id
      ? replacementSearch.text
      : "";
  const query = useAssignmentCandidates(schedule, target, candidateRefresh);
  const candidates = query.data?.candidates;

  const ranked = useMemo(() => {
    if (!candidates || !target) return [];
    const rest = prepareRestCalculation(target, policy);
    return candidates
      .filter((c) => c.employee_id !== person)
      .map((c) => {
        const empShifts = byPerson.get(c.employee_id) ?? [];
        const {
          restBeforeMinutes: before,
          restAfterMinutes: after,
          overlap,
          short,
        } = computeCandidateRestContext(c.employee_id, empShifts, rest);
        const blocked = c.status === "blocked" || overlap;
        const findings = [...c.blockers, ...c.warnings];
        const messages = findings.map((f) => editorFindingLabel(f.code));
        if (
          overlap &&
          !findings.some((f) => f.code === "employee_assignment_overlap")
        )
          messages.push("Shift overlap");
        if (short) messages.push("Short rest");
        const emp = employeesById.get(c.employee_id);
        return {
          c,
          emp,
          name: label(c.employee_id, c.display_name),
          before,
          after,
          short,
          blocked,
          messages,
          shiftCount: empShifts.length,
          beforeHours: Math.max(
            0,
            c.weekly_paid_minutes - c.added_paid_minutes,
          ),
        };
      })
      .sort(
        (a, b) =>
          Number(a.blocked) - Number(b.blocked) ||
          a.messages.length - b.messages.length ||
          a.c.weekly_overtime_minutes - b.c.weekly_overtime_minutes ||
          a.c.weekly_paid_minutes - b.c.weekly_paid_minutes ||
          a.shiftCount - b.shiftCount,
      );
  }, [candidates, target, person, byPerson, employeesById, policy, label]);

  const possible = useMemo(
    () => ranked.reduce((n, r) => n + Number(!r.blocked), 0),
    [ranked],
  );
  const visible = useMemo(() => {
    const matches = findStaffIds(search);
    return ranked.filter(
      (r) =>
        (showBlocked || !r.blocked) &&
        (!matches || matches.has(r.c.employee_id)),
    );
  }, [ranked, search, showBlocked, findStaffIds]);

  function reset() {
    setSelected("");
    setReplacementSearch(null);
  }
  function resetToFirstShift(id: string) {
    const next = firstShift(byPerson.get(id));
    if (!next) return;
    reset();
    setActivePreset("shift");
    setFrom(next.actual_start_datetime.slice(0, 16));
    setTo(next.actual_end_datetime.slice(0, 16));
  }
  function applyCallOffPreset(preset: "shift" | "day" | "three_days") {
    const base =
      initial && initial.assigned_employee_id === person
        ? initial
        : firstShift(byPerson.get(person));
    if (!base) return;
    reset();
    setActivePreset(preset);
    if (preset === "shift") {
      setFrom(base.actual_start_datetime.slice(0, 16));
      setTo(base.actual_end_datetime.slice(0, 16));
      return;
    }
    const dayStr = base.schedule_date;
    setFrom(`${dayStr}T00:00`);
    const daysToAdd = preset === "three_days" ? 2 : 0;
    const d = new Date(`${dayStr}T12:00:00`);
    d.setDate(d.getDate() + daysToAdd);
    const endDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    setTo(`${endDate}T23:59`);
  }

  const content = (
    <div className="calloff-triage">
      {staleLink ? (
        <p role="alert" className="notice notice-error">
          This assignment has changed. Review the schedule before covering the
          absence.
        </p>
      ) : !absent ? (
        <p className="muted">This schedule has no assigned shifts.</p>
      ) : (
        <>
          <div className="calloff-controls">
            <label>
              Absent employee
              <select
                value={person}
                disabled={busy}
                onChange={(e) => {
                  setAbsent(staff.find((p) => p.id === e.target.value));
                  if (activePreset === "custom") reset();
                  else resetToFirstShift(e.target.value);
                }}
              >
                {!byPerson.has(person) && (
                  <option value={person}>{absent.name}</option>
                )}
                {staff.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {byPerson.has(person) && (
              <div className="calloff-window-row">
                <div
                  className="segmented"
                  role="group"
                  aria-label="Absence window preset"
                >
                  <button
                    type="button"
                    aria-pressed={activePreset === "shift"}
                    disabled={busy}
                    onClick={() => applyCallOffPreset("shift")}
                  >
                    1 shift
                  </button>
                  <button
                    type="button"
                    aria-pressed={activePreset === "day"}
                    disabled={busy}
                    onClick={() => applyCallOffPreset("day")}
                  >
                    Full day
                  </button>
                  <button
                    type="button"
                    aria-pressed={activePreset === "three_days"}
                    disabled={busy}
                    onClick={() => applyCallOffPreset("three_days")}
                  >
                    3 days
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  aria-expanded={showCustomDates}
                  onClick={() => setShowCustomDates((v) => !v)}
                >
                  {showCustomDates ? "Hide times" : "Custom…"}
                </button>
              </div>
            )}
            {showCustomDates && (
              <div className="fields-2 calloff-custom-dates">
                <label>
                  From
                  <input
                    type="datetime-local"
                    disabled={busy}
                    value={from}
                    onChange={(e) => {
                      reset();
                      setActivePreset("custom");
                      setFrom(e.target.value);
                    }}
                  />
                </label>
                <label>
                  Until
                  <input
                    type="datetime-local"
                    disabled={busy}
                    value={to}
                    onChange={(e) => {
                      reset();
                      setActivePreset("custom");
                      setTo(e.target.value);
                    }}
                  />
                </label>
              </div>
            )}
          </div>

          {feedback && (
            <p
              role="status"
              className={
                feedback.failed ? "notice notice-error" : "notice notice-info"
              }
            >
              {feedback.message}
            </p>
          )}

          {!valid ? (
            <p className="notice notice-warn">
              Enter valid dates and times with the end after the start.
            </p>
          ) : !target ? (
            <p role="status" className="notice notice-success">
              No remaining shifts overlap this absence window. Record the time
              off in Availability &amp; PTO if needed.
            </p>
          ) : (
            <>
              <div className="calloff-shift-queue">
                <div className="calloff-queue-head">
                  <strong>Affected shifts ({affected.length} remaining)</strong>
                  <span className="fine-print">
                    +{formatHours(target.shift_paid_minutes_snapshot)}
                  </span>
                </div>
                <div
                  className="calloff-chip-row"
                  role="group"
                  aria-label="Affected shifts"
                >
                  {affected.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      className={`pill${a.id === target.id ? " is-active" : ""}`}
                      aria-pressed={a.id === target.id}
                      disabled={busy}
                      onClick={() => {
                        setSelected(a.id);
                        setReplacementSearch(null);
                      }}
                    >
                      {displayLocalDate(a.schedule_date)} ·{" "}
                      {positionWithSlot(a)} ({boardShiftClock(a, true)})
                      {a.locked ? " 🔒" : ""}
                    </button>
                  ))}
                </div>
              </div>

              {schedule.status !== "draft" ? (
                <div className="notice notice-info">
                  <p>
                    Reopen this final schedule as a draft to assign
                    replacements.
                  </p>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={onReopen}
                  >
                    Reopen as draft…
                  </button>
                </div>
              ) : target.locked ? (
                <div className="notice notice-info">
                  <p>
                    This shift is locked. Open it to unlock before replacing.
                  </p>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onReview(target)}
                  >
                    Open shift
                  </button>
                </div>
              ) : (
                <>
                  {query.loading || candidateRefresh === null ? (
                    <p role="status" className="status-line">
                      Ranking safe-to-work replacements…
                    </p>
                  ) : !candidates ? (
                    <LoadError
                      message={
                        query.error ||
                        "This schedule changed. Reload it before reviewing replacements."
                      }
                      onRetry={onReload}
                    />
                  ) : (
                    <>
                      <div className="calloff-filter-row">
                        <input
                          type="search"
                          placeholder={`Filter ${possible} eligible staff…`}
                          aria-label="Find a replacement"
                          value={search}
                          onChange={(e) => {
                            setReplacementSearch({
                              shiftId: target.id,
                              text: e.target.value,
                            });
                          }}
                        />
                        <label className="calloff-blocked-check">
                          <input
                            type="checkbox"
                            checked={showBlocked}
                            onChange={(e) => setShowBlocked(e.target.checked)}
                          />
                          <span>Blocked</span>
                        </label>
                      </div>
                      <p className="fine-print">
                        Ranked by fewest warnings, least OT, lowest hours, and
                        schedule equity.
                      </p>

                      {!visible.length && (
                        <p role="status" className="muted">
                          {search.trim()
                            ? "No visible replacements match this search."
                            : ranked.length
                              ? "All replacements are blocked. Check Blocked to inspect why."
                              : "No other employees are available."}
                        </p>
                      )}

                      <div className="cand-list">
                        {visible.map(
                          ({
                            c,
                            emp,
                            name,
                            before,
                            after,
                            blocked,
                            messages,
                            shiftCount,
                            beforeHours,
                          }) => {
                            const shortBefore =
                              before !== null &&
                              before >= 0 &&
                              before < policy.minimumRestMinutes;
                            const shortAfter =
                              after !== null &&
                              after >= 0 &&
                              after < policy.minimumRestMinutes;
                            const clean = !blocked && messages.length === 0;
                            return (
                              <div
                                key={c.employee_id}
                                className={`cand-item${blocked ? " is-blocked" : ""}`}
                              >
                                <div className="cand-item-head">
                                  <div className="cand-item-toggle">
                                    <span className="cand-name">
                                      <strong>{name}</strong>{" "}
                                      <small>
                                        {emp &&
                                          {
                                            full_time: "FT",
                                            part_time: "PT",
                                            prn: "PRN",
                                          }[emp.employment_type]}
                                        {` · ${shiftCount} sh`}
                                      </small>
                                    </span>
                                    <span
                                      className="cand-hours"
                                      title="Projected workweek hours"
                                    >
                                      {formatHours(beforeHours)} →{" "}
                                      {formatHours(c.weekly_paid_minutes)}
                                    </span>
                                    <span
                                      className={`cand-reason-line is-${blocked ? "danger" : clean ? "ok" : "warn"}`}
                                      title={messages.join(" · ") || "Ready"}
                                    >
                                      {blocked
                                        ? ["Blocked", ...messages].join(" · ")
                                        : c.weekly_overtime_minutes > 0
                                          ? `+${formatHours(Math.min(c.weekly_overtime_minutes, c.added_paid_minutes))} OT${messages.length > 1 ? ` · ${messages[0]}` : ""}`
                                          : messages.join(" · ") ||
                                            "Ready · 0h OT"}
                                    </span>
                                    {!blocked && (
                                      <span
                                        className="cand-hours-bar"
                                        aria-hidden="true"
                                      >
                                        <span
                                          className={`cand-hours-fill is-${c.weekly_overtime_minutes > 0 ? "danger" : clean ? "ok" : "warn"}`}
                                          style={{
                                            width: `${Math.min(100, Math.round((c.weekly_paid_minutes / Math.max(1, policy.weeklyOvertimeThresholdMinutes)) * 100))}%`,
                                          }}
                                        />
                                      </span>
                                    )}
                                    {!blocked && (
                                      <span className="cand-rest-strip">
                                        <span
                                          className={`cand-rest-chip${before !== null && before < 0 ? " is-danger" : shortBefore ? " is-warn" : ""}`}
                                        >
                                          {shortBefore ? "⚠ " : ""}
                                          {restText(before, "before")}
                                        </span>
                                        <span
                                          className="cand-rest-line"
                                          aria-hidden="true"
                                        />
                                        <span
                                          className={`cand-rest-chip${after !== null && after < 0 ? " is-danger" : shortAfter ? " is-warn" : ""}`}
                                        >
                                          {shortAfter ? "⚠ " : ""}
                                          {restText(after, "after")}
                                        </span>
                                      </span>
                                    )}
                                  </div>
                                  {!blocked && (
                                    <button
                                      type="button"
                                      className={`btn btn-sm cand-quick-assign${clean ? " btn-primary" : ""}`}
                                      disabled={busy}
                                      onClick={() =>
                                        onEdit(target, {
                                          kind: "assign",
                                          employee_id: c.employee_id,
                                        })
                                      }
                                    >
                                      {clean ? "Assign" : "Review…"}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          },
                        )}
                      </div>

                      <div className="calloff-footer-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => onEdit(target, { kind: "open" })}
                        >
                          Mark open instead
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-quiet"
                          disabled={busy}
                          onClick={() => onReview(target)}
                        >
                          Open shift / swap…
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </div>
  );

  if (docked) {
    return (
      <>
        <div className="sheet-header-compact">
          <div className="sheet-header-top">
            <div>
              <h2 id="calloff-title">Cover a call-off</h2>
              <p className="sheet-header-sub">
                Live board dimmed to highlight affected shifts
              </p>
            </div>
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              disabled={busy}
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>
        <div className="sheet-body">{content}</div>
      </>
    );
  }

  return (
    <ReviewDialog title="Cover a call-off" onClose={onClose} busy={busy}>
      {content}
    </ReviewDialog>
  );
}
