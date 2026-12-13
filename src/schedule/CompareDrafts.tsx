import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { readCommandResult } from "../lib/ipc";
import { formatHours } from "../lib/duration";
import {
  employeeLabel,
  positionLabel,
  boardShiftClock,
  isOpen,
} from "../lib/board";
import { computeCoverageSegments } from "../lib/handoffTimeline";
import {
  computeFairnessSummary,
  useSchedulingPolicy,
  wallClockMinutes,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import {
  getSchedule,
  listAssignments,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { validateSchedule, type ValidationResult } from "../lib/validation";
import { planLabel } from "./reviewDates";
import { ReviewDialog, ReviewTable } from "./ReviewDialog";

function useDraft(plan: Schedule | undefined) {
  const query = useCommandQuery(
    plan ? plan.id + ":" + plan.revision : null,
    async () => {
      if (!plan) throw new Error("Choose a draft.");
      const [rows, validation] = await Promise.all([
        listAssignments(plan.id).then(readCommandResult),
        validateSchedule(plan.id).then(readCommandResult),
      ]);
      const latest = readCommandResult(await getSchedule(plan.id));
      if (
        latest.revision !== plan.revision ||
        latest.status !== "draft" ||
        latest.archived_at
      )
        throw new Error("A draft changed. Reopen the comparison.");
      return { status: "success" as const, data: { rows, validation, plan } };
    },
  );
  return {
    ...query,
    data:
      !plan || query.loading || query.error || query.stale ? null : query.data,
  };
}

function summarize(
  {
    rows,
    validation,
    plan,
  }: {
    rows: readonly Assignment[];
    validation: ValidationResult;
    plan: Schedule;
  },
  policy: SchedulingPolicy,
) {
  const blocked = new Map<string, { severity: "error" }>();
  for (const issue of validation.findings)
    if (issue.severity === "error") {
      if (issue.assignment_id)
        blocked.set(issue.assignment_id, { severity: "error" });
      if (issue.counterpart_assignment_id)
        blocked.set(issue.counterpart_assignment_id, { severity: "error" });
    }
  const intervals = rows.map((assignment) => ({
    assignment,
    start: wallClockMinutes(assignment.actual_start_datetime),
    end: wallClockMinutes(assignment.actual_end_datetime),
  }));
  const valid = intervals.flatMap(({ start, end, assignment }) =>
    start !== null && end !== null && end > start
      ? [{ start, end, assignment }]
      : [],
  );
  const minutes = computeCoverageSegments(valid, blocked).reduce(
    (n, s) => n + (s.end - s.start) * (s.required - s.validCovered),
    0,
  );
  const complete = validation.complete && !validation.truncated;
  const summary = computeFairnessSummary(
    rows,
    [],
    policy,
    plan.start_date,
    plan.end_date,
  );
  return [
    valid.length === rows.length
      ? formatHours(minutes) + (complete ? "" : " provisional")
      : "Unavailable",
    String(summary.totalSlots - summary.filledSlots),
    String(validation.error_count) + (complete ? "" : " (partial)"),
    String(validation.warning_count) + (complete ? "" : " (partial)"),
    formatHours(summary.totalOvertimeMinutes),
  ];
}

function slotKey(a: Assignment) {
  return JSON.stringify([
    a.schedule_date,
    a.coverage_item_id,
    a.coverage_slot_index_snapshot,
  ]);
}
function changedRows(
  left: readonly Assignment[],
  right: readonly Assignment[],
) {
  const remaining = new Map(right.map((a) => [slotKey(a), a]));
  const result: {
    date: string;
    left?: Assignment;
    right?: Assignment | undefined;
  }[] = [];
  for (const a of left) {
    const key = slotKey(a);
    const b = remaining.get(key);
    remaining.delete(key);
    if (
      !b ||
      a.assigned_employee_id !== b.assigned_employee_id ||
      a.shift_position_id !== b.shift_position_id ||
      a.shift_template_id !== b.shift_template_id ||
      a.actual_start_datetime !== b.actual_start_datetime ||
      a.actual_end_datetime !== b.actual_end_datetime ||
      a.shift_paid_minutes_snapshot !== b.shift_paid_minutes_snapshot ||
      a.locked !== b.locked
    )
      result.push({ date: a.schedule_date, left: a, right: b });
  }
  for (const b of remaining.values())
    result.push({ date: b.schedule_date, right: b });
  return result.sort((a, b) => a.date.localeCompare(b.date));
}

function shift(a: Assignment | undefined) {
  if (!a) return "No slot";
  return (
    <Link
      to={
        "/?" +
        new URLSearchParams({ id: a.schedule_id, assignment: a.id }).toString()
      }
    >
      {isOpen(a) ? "Open shift" : employeeLabel(a)} · {positionLabel(a)} ·{" "}
      {boardShiftClock(a)} · {formatHours(a.shift_paid_minutes_snapshot)}
      {a.locked ? " · Locked" : ""}
    </Link>
  );
}
function range(p: Schedule) {
  return p.start_date + "/" + p.end_date;
}

export function CompareDrafts({
  plans,
  onClose,
}: {
  plans: readonly Schedule[];
  onClose: () => void;
}) {
  const policy = useSchedulingPolicy();
  const drafts = plans.filter((p) => p.status === "draft" && !p.archived_at);
  const counts = new Map<string, number>();
  for (const p of drafts) counts.set(range(p), (counts.get(range(p)) ?? 0) + 1);
  const options = drafts.filter((p) => (counts.get(range(p)) ?? 0) > 1);
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const a = options.find((p) => p.id === first) ?? options[0];
  const others = options.filter(
    (p) => a && range(a) === range(p) && p.id !== a.id,
  );
  const b = others.find((p) => p.id === second) ?? others[0];
  const left = useDraft(a);
  const right = useDraft(b);
  const comparison = useMemo(
    () =>
      left.data && right.data
        ? {
            a: summarize(left.data, policy),
            b: summarize(right.data, policy),
            changes: changedRows(left.data.rows, right.data.rows),
          }
        : null,
    [left.data, right.data, policy],
  );
  const choice = (
    value: Schedule,
    list: Schedule[],
    label: string,
    choose: (v: string) => void,
  ) => (
    <label>
      {label}
      <select value={value.id} onChange={(e) => choose(e.target.value)}>
        {list.map((p) => (
          <option key={p.id} value={p.id}>
            {planLabel(p)} · rev {p.revision} ·{" "}
            {new Date(p.created_at).toLocaleString()}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <ReviewDialog title="Compare drafts" onClose={onClose}>
      {!a || !b ? (
        <p>
          Two active drafts with the same start and end dates are needed.
          Generate another draft for the same dates to compare alternatives.
        </p>
      ) : (
        <>
          <div className="review-fields">
            {choice(a, options, "Draft A", setFirst)}
            {choice(b, others, "Draft B", setSecond)}
          </div>
          <p className="fine-print">
            Only drafts with matching dates appear. Opening a shift leaves the
            current schedule unchanged.
          </p>
          {(left.loading || right.loading) && (
            <p role="status">Checking both drafts…</p>
          )}
          {(left.error || right.error) && (
            <p role="alert" className="notice notice-error">
              {left.error || right.error}
            </p>
          )}
          {comparison && (
            <>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Current rules</th>
                    {[a, b].map((p, i) => (
                      <th key={p.id}>
                        <Link to={"/?id=" + encodeURIComponent(p.id)}>
                          {i ? "B" : "A"} · {p.name}
                        </Link>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[
                    "Uncovered hours",
                    "Open shifts",
                    "Blockers",
                    "Warnings",
                    "Weekly overtime",
                  ].map((label, i) => (
                    <tr key={label}>
                      <th scope="row">{label}</th>
                      <td>{comparison.a[i]}</td>
                      <td>{comparison.b[i]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="fine-print">
                Uncovered hours count simultaneous gaps across actual shift
                times, including blocked slots and double bookings. Overtime
                uses paid minutes within these dates.
              </p>
              <h3>{comparison.changes.length} changed slots</h3>
              {comparison.changes.length > 0 && (
                <ReviewTable
                  key={a.id + b.id}
                  rows={comparison.changes}
                  headers={["Date", "Draft A", "Draft B"]}
                  render={(r) => (
                    <>
                      <td>{r.date}</td>
                      <td>{shift(r.left)}</td>
                      <td>{shift(r.right)}</td>
                    </>
                  )}
                />
              )}
            </>
          )}
        </>
      )}
    </ReviewDialog>
  );
}
