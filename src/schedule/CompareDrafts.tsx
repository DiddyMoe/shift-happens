import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { readCommandResult } from "../lib/ipc";
import { formatHours } from "../lib/duration";
import { staffLabels } from "../lib/staffLabels";
import {
  employeeLabel,
  positionLabel,
  boardShiftClock,
  isOpen,
} from "../lib/board";
import { computeCoverageSegments } from "../lib/handoffTimeline";
import {
  draftWorkload,
  useSchedulingPolicy,
  wallClockMinutes,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import {
  getSchedule,
  planLabel,
  listAssignments,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import {
  blockingAssignments,
  provisionalCoverage,
  validateSchedule,
  type ValidationResult,
} from "../lib/validation";
import { ReviewDialog, ReviewTable } from "./ReviewDialog";

function useDraft(plan: Schedule | undefined, policy: SchedulingPolicy) {
  const query = useAsyncQuery(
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
      return { rows, validation };
    },
  );
  const data =
    !plan || query.loading || query.error || query.stale ? null : query.data;
  const summary = useMemo(
    () => data && summarize(data, policy),
    [data, policy],
  );
  return { ...query, data, summary };
}

function summarize(
  {
    rows,
    validation,
  }: {
    rows: readonly Assignment[];
    validation: ValidationResult;
  },
  policy: SchedulingPolicy,
) {
  const blocked = blockingAssignments(validation);
  const valid = [];
  for (const assignment of rows) {
    const start = wallClockMinutes(assignment.actual_start_datetime);
    const end = wallClockMinutes(assignment.actual_end_datetime);
    if (start !== null && end !== null && end > start)
      valid.push({ start, end, assignment });
  }
  const minutes = computeCoverageSegments(valid, blocked).reduce(
    (n, s) => n + (s.end - s.start) * (s.required - s.validCovered),
    0,
  );
  const complete = validation.complete && !validation.truncated;
  const summary = draftWorkload(rows, policy);
  return [
    valid.length === rows.length
      ? formatHours(minutes) +
        (provisionalCoverage(validation) ? " provisional" : "")
      : "Unavailable",
    String(summary.openSlots),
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
function holidayChanged(a: Assignment, b: Assignment) {
  return (
    a.holiday_name_snapshot !== b.holiday_name_snapshot ||
    a.holiday_set_snapshot !== b.holiday_set_snapshot ||
    a.holiday_coverage_behavior_snapshot !==
      b.holiday_coverage_behavior_snapshot
  );
}

function holidayLabel(a: Assignment) {
  if (!a.holiday_name_snapshot) return "No holiday";
  const set = a.holiday_set_snapshot;
  const rotation =
    set && set !== "none" ? "Set " + set.toUpperCase() : "No set";
  return `${a.holiday_name_snapshot} · ${rotation} · ${a.holiday_coverage_behavior_snapshot === "custom" ? "Custom" : "Normal"} coverage`;
}

// Staff exports prefer the captured label and fall back to the shift name.
function printedShift(a: Assignment) {
  return a.shift_display_snapshot ?? a.shift_name_snapshot;
}

function printedEmployee(a: Assignment) {
  return a.staff_copy_label ?? a.employee_display_name_snapshot;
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
      employeeLabel(a) !== employeeLabel(b) ||
      printedEmployee(a) !== printedEmployee(b) ||
      a.shift_position_id !== b.shift_position_id ||
      positionLabel(a) !== positionLabel(b) ||
      holidayChanged(a, b) ||
      a.shift_template_id !== b.shift_template_id ||
      a.shift_name_snapshot !== b.shift_name_snapshot ||
      printedShift(a) !== printedShift(b) ||
      a.coverage_item_display_snapshot !== b.coverage_item_display_snapshot ||
      a.shift_category_snapshot !== b.shift_category_snapshot ||
      a.shift_night_snapshot !== b.shift_night_snapshot ||
      a.shift_recovery_snapshot !== b.shift_recovery_snapshot ||
      a.assignment_source !== b.assignment_source ||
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

function shift(a: Assignment | undefined, other: Assignment | undefined) {
  if (!a) return "No slot";
  // Identical clocks can come from different templates. Manual assignments
  // also change how rest rules apply even when the person stays the same.
  const details: string[] = [];
  if (other) {
    const name = printedEmployee(a);
    if (
      name &&
      name !== printedEmployee(other) &&
      (a.assigned_employee_id === other.assigned_employee_id ||
        name !== employeeLabel(a))
    )
      details.push(`Staff copy shows “${name}”`);
    if (printedShift(a) !== printedShift(other)) details.push(printedShift(a));
    else if (
      a.shift_template_id !== other.shift_template_id ||
      a.shift_name_snapshot !== other.shift_name_snapshot
    )
      details.push(a.shift_name_snapshot);
    if (
      a.coverage_item_display_snapshot !== other.coverage_item_display_snapshot
    )
      details.push(a.coverage_item_display_snapshot ?? "No coverage label");
    if (a.shift_category_snapshot !== other.shift_category_snapshot)
      details.push(`Category ${a.shift_category_snapshot}`);
    if (a.shift_night_snapshot !== other.shift_night_snapshot)
      details.push(
        a.shift_night_snapshot ? "Counts as night" : "Doesn’t count as night",
      );
    if (a.shift_recovery_snapshot !== other.shift_recovery_snapshot)
      details.push(
        a.shift_recovery_snapshot
          ? "Recovery required"
          : "No recovery requirement",
      );
    if (a.assignment_source !== other.assignment_source)
      details.push(a.assignment_source === "manual" ? "Manual" : "Generated");
  }
  if (other ? holidayChanged(a, other) : a.holiday_name_snapshot)
    details.push(holidayLabel(a));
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
      {details.length > 0 && " · " + details.join(" · ")}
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
  const left = useDraft(a, policy);
  const right = useDraft(b, policy);
  const summaryA = left.summary;
  const summaryB = right.summary;
  const changes = useMemo(() => {
    if (!left.data || !right.data) return null;
    const labels = staffLabels([], left.data.rows, right.data.rows);
    return changedRows(
      labels.assignments(left.data.rows, true),
      labels.assignments(right.data.rows, true),
    );
  }, [left.data, right.data]);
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
          {changes && summaryA && summaryB && (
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
                      <td>{summaryA[i]}</td>
                      <td>{summaryB[i]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="fine-print">
                Uncovered hours count simultaneous gaps across actual shift
                times, including blocked slots and double bookings. Overtime
                uses paid minutes within these dates.
              </p>
              <h3>
                {changes.length} changed{" "}
                {changes.length === 1 ? "slot" : "slots"}
              </h3>
              {changes.length > 0 && (
                <ReviewTable
                  key={a.id + b.id}
                  rows={changes}
                  headers={["Date", "Draft A", "Draft B"]}
                  render={(r) => (
                    <>
                      <td>{r.date}</td>
                      <td>{shift(r.left, r.right)}</td>
                      <td>{shift(r.right, r.left)}</td>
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
