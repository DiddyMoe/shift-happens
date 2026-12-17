import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import {
  boardShiftClock,
  employeeLabel,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { editorFindingLabel } from "../lib/editorText";
import { employmentShortLabels } from "../lib/employees";
import { displayLocalDate, moveDate } from "../lib/localDate";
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

const overtimeLabel = editorFindingLabel("projected_overtime");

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
  const tone =
    minutes !== null && minutes < 0 ? " is-danger" : short ? " is-warn" : "";
  return (
    <span className={`cand-rest-chip${tone}`}>
      {short && <span aria-hidden="true">▲ </span>}
      {restText(minutes, side)}
      {short && <span className="visually-hidden"> (short)</span>}
    </span>
  );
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
  // #2 Ephemeral phone-tree "No answer / Skip" list for this call-off session
  const [skippedIds, setSkippedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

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
        !skippedIds.has(r.c.employee_id) &&
        (!matches || matches.has(r.c.employee_id)),
    );
  }, [ranked, search, showBlocked, skippedIds, findStaffIds]);
  const skippedList = useMemo(
    () => ranked.filter((r) => skippedIds.has(r.c.employee_id)),
    [ranked, skippedIds],
  );

  const staleText =
    "This assignment has changed. Review the schedule before covering the absence.";
  const replaceable = !!target && schedule.status === "draft" && !target.locked;
  const ranking = replaceable && (query.loading || candidateRefresh === null);
  // Read out the results of choosing a window or shift. A window typed into
  // the custom fields is left silent, and so is the search, so neither
  // speaks over each keystroke.
  useAnnouncement(staleLink ? staleText : null, "assertive");
  useAnnouncement(
    absent && valid && !target && activePreset !== "custom"
      ? "No remaining shifts overlap this absence window."
      : null,
  );
  useAnnouncement(ranking ? "Ranking safe-to-work replacements…" : null);
  useAnnouncement(
    replaceable && !ranking && candidates && !visible.length && !search.trim()
      ? ranked.length
        ? "All replacements are blocked."
        : "No other employees are available."
      : null,
  );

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
    // A day is the civil day the shift starts on, midnight to midnight: the
    // window a full-day PTO entry blocks. The schedule date can be the day
    // before (a shift that starts after midnight), so it is not used here.
    const day = base.actual_start_datetime.slice(0, 10);
    setFrom(`${day}T00:00`);
    setTo(`${moveDate(day, preset === "three_days" ? 3 : 1)}T00:00`);
  }

  const content = (
    <div className="calloff-triage">
      {staleLink ? (
        <p className="notice notice-error">{staleText}</p>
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
            // The workspace announces this feedback; showing it is enough.
            <p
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
            <div className="notice notice-success">
              <p>
                No remaining shifts overlap this absence window. Close the loop
                by logging this absence in Availability &amp; PTO.
              </p>
              <Link
                className="btn btn-sm btn-primary"
                to={`/availability-pto?employee=${encodeURIComponent(person)}`}
              >
                Log sick time or PTO for {absent.name} →
              </Link>
            </div>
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
                      {a.locked ? " · Locked" : ""}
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
                    <p className="status-line">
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
                        <p className="muted">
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
                                          employmentShortLabels[
                                            emp.employment_type
                                          ]}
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
                                          ? // The overtime figure replaces its own warning; show the next one.
                                            [
                                              `+${formatHours(Math.min(c.weekly_overtime_minutes, c.added_paid_minutes))} OT`,
                                              ...messages
                                                .filter(
                                                  (m) => m !== overtimeLabel,
                                                )
                                                .slice(0, 1),
                                            ].join(" · ")
                                          : messages.join(" · ") ||
                                            `Ready · ${formatHours(0)} OT`}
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
                                        <RestChip
                                          minutes={before}
                                          side="before"
                                          minimum={policy.minimumRestMinutes}
                                        />
                                        <span
                                          className="cand-rest-line"
                                          aria-hidden="true"
                                        />
                                        <RestChip
                                          minutes={after}
                                          side="after"
                                          minimum={policy.minimumRestMinutes}
                                        />
                                      </span>
                                    )}
                                  </div>
                                  {!blocked && (
                                    <div className="cluster">
                                      <button
                                        type="button"
                                        className="btn btn-sm btn-quiet"
                                        disabled={busy}
                                        title="Mark voicemail or declined for this call-off session"
                                        onClick={() =>
                                          setSkippedIds((prev) => {
                                            const next = new Set(prev);
                                            next.add(c.employee_id);
                                            return next;
                                          })
                                        }
                                      >
                                        No answer
                                      </button>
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
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          },
                        )}
                      </div>

                      {skippedList.length > 0 && (
                        <div
                          className="panel-quiet"
                          style={{ padding: "8px 10px" }}
                        >
                          <div
                            className="fine-print"
                            style={{ marginBottom: 4 }}
                          >
                            Tried &amp; skipped this call-off (
                            {skippedList.length})
                          </div>
                          <div className="cluster">
                            {skippedList.map((r) => (
                              <button
                                key={r.c.employee_id}
                                type="button"
                                className="btn btn-sm btn-quiet"
                                onClick={() =>
                                  setSkippedIds((prev) => {
                                    const next = new Set(prev);
                                    next.delete(r.c.employee_id);
                                    return next;
                                  })
                                }
                              >
                                {r.name} (no answer) · Undo
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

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
