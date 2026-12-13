import { useMemo, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { employeeLabel, positionLabel } from "../lib/board";
import { formatHours } from "../lib/duration";
import { editorFindingLabels } from "../lib/editorText";
import { displayLocalDateTime } from "../lib/localDateTime";
import type { Feedback } from "../lib/recordFeedback";
import { getCandidates, type EditorAction } from "../lib/scheduleEditor";
import {
  computeCandidateRestContext,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import type { Assignment, Schedule } from "../lib/schedules";
import { ReviewDialog, ReviewTable } from "./ReviewDialog";

function span(a: Assignment) {
  return (
    positionLabel(a) +
    " · " +
    displayLocalDateTime(a.actual_start_datetime)
      .slice(0, 16)
      .replace("T", " ") +
    " – " +
    displayLocalDateTime(a.actual_end_datetime).slice(0, 16).replace("T", " ")
  );
}
function gap(value: number | null) {
  return value === null ? "—" : value < 0 ? "Overlap" : formatHours(value);
}
export function CallOff({
  initialShift,
  schedule,
  rows,
  policy,
  busy,
  feedback,
  onEdit,
  onClose,
  onReview,
  onReopen,
}: {
  initialShift: string;
  schedule: Schedule;
  rows: readonly Assignment[];
  policy: SchedulingPolicy;
  busy: boolean;
  feedback: Feedback | null;
  onEdit: (a: Assignment, action: EditorAction) => void;
  onClose: () => void;
  onReview: (a: Assignment) => void;
  onReopen: () => void;
}) {
  const byPerson = useMemo(() => {
    const groups = new Map<string, Assignment[]>();
    for (const a of rows) {
      if (!a.assigned_employee_id || a.open_shift) continue;
      const list = groups.get(a.assigned_employee_id) ?? [];
      list.push(a);
      groups.set(a.assigned_employee_id, list);
    }
    return groups;
  }, [rows]);
  // Keep the original list so the last reassignment doesn't switch the absence to another person.
  const [staff] = useState(() =>
    [...byPerson]
      .flatMap(([id, list]) =>
        list[0] ? [{ id, name: employeeLabel(list[0]) }] : [],
      )
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  const [initial] = useState(() =>
    initialShift ? rows.find((a) => a.id === initialShift) : undefined,
  );
  const [person, setPerson] = useState(
    initial?.assigned_employee_id ?? staff[0]?.id ?? "",
  );
  const first = initial ?? byPerson.get(person)?.[0];
  const [from, setFrom] = useState(
    first?.actual_start_datetime.slice(0, 16) ?? "",
  );
  const [to, setTo] = useState(first?.actual_end_datetime.slice(0, 16) ?? "");
  const [selected, setSelected] = useState(initialShift);
  const [choice, setChoice] = useState("");
  const [search, setSearch] = useState("");
  const [showBlocked, setShowBlocked] = useState(false);
  const valid = !!from && !!to && from < to;
  const affected = useMemo(
    () =>
      valid
        ? (byPerson.get(person) ?? []).filter(
            (a) =>
              a.actual_start_datetime.slice(0, 16) < to &&
              a.actual_end_datetime.slice(0, 16) > from,
          )
        : [],
    [valid, person, byPerson, to, from],
  );
  const target = affected.find((a) => a.id === selected) ?? affected[0];
  const editable = schedule.status === "draft" && target && !target.locked;
  const key =
    editable && target
      ? JSON.stringify([target.id, target.revision, schedule.revision])
      : null;
  const query = useCommandQuery(key, () =>
    getCandidates(schedule.id, target?.id ?? ""),
  );
  const match =
    query.data?.schedule_revision === schedule.revision &&
    query.data.assignment_revision === target?.revision &&
    query.data.assignment_id === target?.id;
  const candidates =
    key && match && !query.loading && !query.error && !query.stale
      ? query.data?.candidates
      : null;
  const ranked = useMemo(() => {
    if (!candidates || !target) return [];
    return candidates
      .filter((c) => c.employee_id !== person)
      .map((c) => {
        const rest = computeCandidateRestContext(
          c.employee_id,
          target,
          byPerson.get(c.employee_id) ?? [],
          policy.workweekStart,
        );
        const before = rest.restBeforeMinutes,
          after = rest.restAfterMinutes;
        const overlap =
          (before !== null && before < 0) || (after !== null && after < 0);
        const short =
          (before !== null &&
            before < policy.minimumRestMinutes &&
            (policy.quickTurnaroundRuleEnabled || rest.recoveryBefore)) ||
          (after !== null &&
            after < policy.minimumRestMinutes &&
            (policy.quickTurnaroundRuleEnabled ||
              target.shift_recovery_snapshot));
        const blocked = c.status === "blocked" || overlap;
        const messages = [...c.blockers, ...c.warnings].map(
          (f) => editorFindingLabels[f.code] ?? f.code.replaceAll("_", " "),
        );
        if (short && !overlap) messages.push("Short rest");
        return { c, before, after, blocked, messages };
      })
      .sort(
        (a, b) =>
          Number(a.blocked) - Number(b.blocked) ||
          a.messages.length - b.messages.length ||
          a.c.weekly_overtime_minutes - b.c.weekly_overtime_minutes ||
          a.c.weekly_paid_minutes - b.c.weekly_paid_minutes,
      );
  }, [candidates, target, person, byPerson, policy]);
  const visible = ranked.filter(
    (r) =>
      (showBlocked || !r.blocked) &&
      r.c.display_name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const chosen = visible.find((r) => r.c.employee_id === choice && !r.blocked);
  function reset() {
    setSelected("");
    setChoice("");
    setSearch("");
  }
  return (
    <ReviewDialog title="Cover a call-off" onClose={onClose} busy={busy}>
      {initialShift && !initial?.assigned_employee_id ? (
        <p>
          This shift is no longer assigned. Review the schedule before
          continuing.
        </p>
      ) : !staff.length ? (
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
                  reset();
                  setPerson(e.target.value);
                  const next = byPerson.get(e.target.value)?.[0];
                  if (next) {
                    setFrom(next.actual_start_datetime.slice(0, 16));
                    setTo(next.actual_end_datetime.slice(0, 16));
                  }
                }}
              >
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
                  setTo(e.target.value);
                }}
              />
            </label>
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
            <p>Enter an end time after the start.</p>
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
                    setChoice("");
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
                  {query.loading ? (
                    <p role="status">Checking replacements…</p>
                  ) : !candidates ? (
                    <p className="notice notice-error">
                      {query.error ||
                        "This schedule changed. Reload it before reviewing replacements."}
                    </p>
                  ) : (
                    <>
                      <div className="cluster">
                        <strong>
                          {ranked.filter((r) => !r.blocked).length} possible
                          replacements · +
                          {formatHours(target.shift_paid_minutes_snapshot)}
                        </strong>
                        <input
                          type="search"
                          placeholder="Find a replacement"
                          aria-label="Find a replacement"
                          value={search}
                          onChange={(e) => {
                            setSearch(e.target.value);
                            setChoice("");
                          }}
                        />
                        <label>
                          <input
                            type="checkbox"
                            checked={showBlocked}
                            onChange={(e) => setShowBlocked(e.target.checked)}
                          />{" "}
                          Show blocked
                        </label>
                      </div>
                      <p className="fine-print">
                        Fewest concerns first, then least overtime and lowest
                        weekly hours. Rest and projected hours include only this
                        schedule. Overlapping shifts cannot be selected here.
                      </p>
                      <ReviewTable
                        key={String(key) + search + showBlocked}
                        headers={[
                          "Replacement",
                          "Week after",
                          "Overtime",
                          "Rest before / after",
                          "Review",
                        ]}
                        rows={visible}
                        render={({ c, before, after, blocked, messages }) => (
                          <>
                            <td>
                              <label>
                                <input
                                  type="radio"
                                  name="replacement"
                                  checked={choice === c.employee_id}
                                  disabled={busy || blocked}
                                  onChange={() => setChoice(c.employee_id)}
                                />
                                {c.display_name}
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
                              {blocked ? "Blocked · " : ""}
                              {messages.join(" · ") || "Ready"}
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
                              setChoice("");
                            }
                          }}
                        >
                          {chosen
                            ? "Assign " + chosen.c.display_name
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
