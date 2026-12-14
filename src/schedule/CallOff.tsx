import { useMemo, useState } from "react";
import { LoadError } from "../RecordControls";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import {
  employeeLabel,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { editorFindingLabels } from "../lib/editorText";
import {
  displayLocalDateTime,
  formatLocalDateTime,
  fromNativeDateTimeInput,
} from "../lib/localDateTime";
import type { Feedback } from "../lib/recordFeedback";
import type { Candidate, EditorAction } from "../lib/scheduleEditor";
import {
  computeCandidateRestContext,
  prepareRestCalculation,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import type { Assignment, Schedule } from "../lib/schedules";
import { ReviewDialog, ReviewTable } from "./ReviewDialog";

function span(a: Assignment) {
  return `${positionWithSlot(a)} · ${displayLocalDateTime(a.actual_start_datetime)} – ${displayLocalDateTime(a.actual_end_datetime)}`;
}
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
function gap(value: number | null) {
  return value === null ? "—" : value < 0 ? "Overlap" : formatHours(value);
}
export function CallOff({
  candidateRefresh,
  initialShift,
  expectedEmployee,
  roster,
  schedule,
  policy,
  busy,
  feedback,
  onEdit,
  onReload,
  onClose,
  onReview,
  onReopen,
}: {
  candidateRefresh: number | null;
  initialShift: string;
  expectedEmployee: string | null;
  roster: AssignmentIndex;
  schedule: Schedule;
  policy: SchedulingPolicy;
  busy: boolean;
  feedback: Feedback | null;
  onEdit: (a: Assignment, action: EditorAction) => void;
  onReload: () => void;
  onClose: () => void;
  onReview: (a: Assignment) => void;
  onReopen: () => void;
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
  // Retain the selected absence after its last shift is covered, but refresh
  // the other choices, including anyone just given their first shift.
  const [absent, setAbsent] = useState(
    () => staff.find((p) => p.id === initial?.assigned_employee_id) ?? staff[0],
  );
  const person = absent?.id ?? "";
  const [first] = useState(() => initial ?? firstShift(byPerson.get(person)));
  const [from, setFrom] = useState(
    first?.actual_start_datetime.slice(0, 16) ?? "",
  );
  const [to, setTo] = useState(first?.actual_end_datetime.slice(0, 16) ?? "");
  const [customWindow, setCustomWindow] = useState(false);
  const [selected, setSelected] = useState(initialShift);
  // A refreshed candidate list must require a fresh selection, even if the
  // same employee appears among the options for another shift.
  const [choice, setChoice] = useState<Candidate | null>(null);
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
  const target = staleLink
    ? undefined
    : (affected.find((a) => a.id === selected) ?? affected[0]);
  // Covering a shift can advance the picker without a select change event.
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
        const {
          restBeforeMinutes: before,
          restAfterMinutes: after,
          overlap,
          short,
        } = computeCandidateRestContext(
          c.employee_id,
          byPerson.get(c.employee_id) ?? [],
          rest,
        );
        const blocked = c.status === "blocked" || overlap;
        const findings = [...c.blockers, ...c.warnings];
        const messages = findings.map(
          (f) => editorFindingLabels[f.code] ?? f.code.replaceAll("_", " "),
        );
        if (
          overlap &&
          !findings.some((f) => f.code === "employee_assignment_overlap")
        )
          messages.push("Shift overlap");
        if (short) messages.push("Short rest");
        return {
          c,
          name: label(c.employee_id, c.display_name),
          before,
          after,
          blocked,
          messages,
        };
      })
      .sort(
        (a, b) =>
          Number(a.blocked) - Number(b.blocked) ||
          a.messages.length - b.messages.length ||
          a.c.weekly_overtime_minutes - b.c.weekly_overtime_minutes ||
          a.c.weekly_paid_minutes - b.c.weekly_paid_minutes,
      );
  }, [candidates, target, person, byPerson, policy, label]);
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
  const chosen = visible.find((r) => r.c === choice && !r.blocked);
  function reset() {
    setSelected("");
    setChoice(null);
    setReplacementSearch(null);
  }
  function resetToFirstShift(id: string) {
    const next = firstShift(byPerson.get(id));
    if (!next) return;
    reset();
    setCustomWindow(false);
    setFrom(next.actual_start_datetime.slice(0, 16));
    setTo(next.actual_end_datetime.slice(0, 16));
  }
  return (
    <ReviewDialog title="Cover a call-off" onClose={onClose} busy={busy}>
      {staleLink ? (
        <p role="alert">
          This assignment has changed. Review the schedule before covering the
          absence.
        </p>
      ) : !absent ? (
        <p>This schedule has no assigned shifts.</p>
      ) : (
        <>
          <p>
            Choose the actual absence window, including overnight hours. Only
            shifts you confirm will change. Record the absence separately in
            Availability &amp; PTO if needed.
          </p>
          <fieldset className="review-fields" disabled={busy}>
            <label>
              Absent employee
              <select
                value={person}
                onChange={(e) => {
                  setAbsent(staff.find((p) => p.id === e.target.value));
                  if (customWindow) reset();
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
            <label>
              From
              <input
                type="datetime-local"
                value={from}
                onChange={(e) => {
                  reset();
                  setCustomWindow(true);
                  setFrom(e.target.value);
                }}
              />
            </label>
            <label>
              Until
              <input
                type="datetime-local"
                value={to}
                onChange={(e) => {
                  reset();
                  setCustomWindow(true);
                  setTo(e.target.value);
                }}
              />
            </label>
            {customWindow && byPerson.has(person) && (
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => resetToFirstShift(person)}
              >
                Use first shift
              </button>
            )}
          </fieldset>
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
            <p>Enter valid dates and times with the end after the start.</p>
          ) : !target ? (
            <p role="status">No remaining assignments overlap this absence.</p>
          ) : (
            <>
              <label>
                Affected shifts · {affected.length} remaining
                <select
                  disabled={busy}
                  value={target.id}
                  onChange={(e) => {
                    setSelected(e.target.value);
                    setChoice(null);
                    setReplacementSearch(null);
                  }}
                >
                  {affected.map((a) => (
                    <option key={a.id} value={a.id}>
                      {span(a)}
                      {a.locked ? " · Locked" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {schedule.status !== "draft" ? (
                <div className="cluster">
                  <p>Reopen the final schedule before making changes.</p>
                  <button className="btn" onClick={onReopen}>
                    Reopen as draft…
                  </button>
                </div>
              ) : target.locked ? (
                <div className="cluster">
                  <p>
                    This shift is locked. Review it on the board to unlock it.
                  </p>
                  <button className="btn" onClick={() => onReview(target)}>
                    Review shift
                  </button>
                </div>
              ) : (
                <>
                  {query.loading || candidateRefresh === null ? (
                    <p role="status">Checking replacements…</p>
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
                      <div className="cluster">
                        <strong>
                          {possible} possible{" "}
                          {possible === 1 ? "replacement" : "replacements"} · +
                          {formatHours(target.shift_paid_minutes_snapshot)}
                        </strong>
                        <input
                          type="search"
                          placeholder="Find a replacement"
                          aria-label="Find a replacement"
                          value={search}
                          onChange={(e) => {
                            setReplacementSearch({
                              shiftId: target.id,
                              text: e.target.value,
                            });
                            setChoice(null);
                          }}
                        />
                        <label>
                          <input
                            type="checkbox"
                            checked={showBlocked}
                            onChange={(e) => {
                              setShowBlocked(e.target.checked);
                              setChoice(null);
                            }}
                          />{" "}
                          Show blocked
                        </label>
                      </div>
                      <p className="fine-print">
                        Fewest concerns first, then least overtime and lowest
                        weekly hours. Rest and projected hours include only this
                        schedule. Overlapping shifts cannot be selected here.
                      </p>
                      {!visible.length && (
                        <p role="status">
                          {search.trim()
                            ? "No visible replacements match this search."
                            : ranked.length
                              ? "All replacements are blocked. Select Show blocked to review why."
                              : "No other employees are available to review."}
                        </p>
                      )}
                      <ReviewTable
                        key={JSON.stringify([
                          target.id,
                          target.revision,
                          schedule.revision,
                          search,
                          showBlocked,
                        ])}
                        headers={[
                          "Replacement",
                          "Week after",
                          "Overtime",
                          "Rest before / after",
                          "Review",
                        ]}
                        rows={visible}
                        onPageChange={() => setChoice(null)}
                        render={({
                          c,
                          name,
                          before,
                          after,
                          blocked,
                          messages,
                        }) => (
                          <>
                            <td>
                              <label>
                                <input
                                  type="radio"
                                  name="replacement"
                                  checked={choice === c}
                                  disabled={busy || blocked}
                                  onChange={() => setChoice(c)}
                                />
                                {name}
                              </label>
                            </td>
                            <td>
                              {formatHours(c.weekly_paid_minutes)}
                              {!c.workweek_complete ? " (partial)" : ""}
                            </td>
                            <td>{formatHours(c.weekly_overtime_minutes)}</td>
                            <td>
                              {gap(before)} / {gap(after)}
                            </td>
                            <td>
                              {(blocked
                                ? ["Blocked", ...messages]
                                : messages
                              ).join(" · ") || "Ready"}
                            </td>
                          </>
                        )}
                      />
                      <div className="cluster">
                        <button
                          className="btn btn-primary"
                          disabled={!chosen || busy}
                          onClick={() => {
                            if (chosen) {
                              onEdit(target, {
                                kind: "assign",
                                employee_id: chosen.c.employee_id,
                              });
                              setChoice(null);
                            }
                          }}
                        >
                          {chosen
                            ? "Assign " + chosen.name
                            : "Select a replacement"}
                        </button>
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={() => onReview(target)}
                        >
                          Review or mark open…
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
    </ReviewDialog>
  );
}
