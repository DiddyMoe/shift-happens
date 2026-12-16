import { formatLocalTimestamp } from "../lib/fileDetails";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { LoadError } from "../RecordControls";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { getSettings } from "../lib/ipc";
import { formatHours } from "../lib/duration";
import { displayLocalDateWithWeekday } from "../lib/localDate";
import { magnetStyle } from "../lib/magnetColor";
import { staffLabels } from "../lib/staffLabels";
import {
  employeeLabel,
  positionLabel,
  positionWithSlot,
  boardShiftClock,
  isOpen,
} from "../lib/board";
import { uncoveredMinutes } from "../lib/handoffTimeline";
import {
  draftWorkload,
  policyFromSettings,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import {
  planChoiceDetails,
  planLabel,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import {
  blockingAssignments,
  provisionalCoverage,
  loadReviewedAssignments,
  type ValidationResult,
} from "../lib/validation";
import { ReviewDialog, ReviewTable } from "./ReviewDialog";

function useDraft(plan: Schedule | undefined, policy: SchedulingPolicy | null) {
  const query = useAsyncQuery(
    plan ? plan.id + ":" + plan.revision : null,
    async () => {
      if (!plan) throw new Error("Choose a draft.");
      return loadReviewedAssignments(plan);
    },
  );
  const data = query.currentData;
  const summary = useMemo(
    () => data && policy && summarize(data, policy),
    [data, policy],
  );
  return { ...query, data, summary };
}

interface DraftSummaryMetric {
  readonly label: string;
  readonly display: string;
  readonly value: number | null;
  readonly formatDelta: (delta: number) => string;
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
): readonly DraftSummaryMetric[] {
  const minutes = uncoveredMinutes(rows, blockingAssignments(validation));
  const complete = validation.complete && !validation.truncated;
  const summary = draftWorkload(rows, policy);
  const signedHours = (d: number) =>
    d === 0 ? "Same" : `${d > 0 ? "+" : "−"}${formatHours(Math.abs(d))}`;
  const signedCount = (d: number) =>
    d === 0 ? "Same" : `${d > 0 ? "+" : "−"}${Math.abs(d)}`;
  return [
    {
      label: "Uncovered hours",
      display:
        minutes !== null
          ? formatHours(minutes) +
            (provisionalCoverage(validation) ? " provisional" : "")
          : "Unavailable",
      value: minutes,
      formatDelta: signedHours,
    },
    {
      label: "Open shifts",
      display: String(summary.openSlots),
      value: summary.openSlots,
      formatDelta: signedCount,
    },
    {
      label: "Blockers",
      display: String(validation.error_count) + (complete ? "" : " (partial)"),
      value: complete ? validation.error_count : null,
      formatDelta: signedCount,
    },
    {
      label: "Warnings",
      display:
        String(validation.warning_count) + (complete ? "" : " (partial)"),
      value: complete ? validation.warning_count : null,
      formatDelta: signedCount,
    },
    {
      label: "Weekly overtime",
      display: formatHours(summary.totalOvertimeMinutes),
      value: summary.totalOvertimeMinutes,
      formatDelta: signedHours,
    },
  ];
}

// An added shift has no coverage slot to pair with another draft's.
function slotKey(a: Assignment) {
  return JSON.stringify([
    a.schedule_date,
    a.coverage_item_id ?? "added:" + a.id,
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
      a.coverage_required_count_snapshot !==
        b.coverage_required_count_snapshot ||
      a.coverage_template_name_snapshot !== b.coverage_template_name_snapshot ||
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
      a.notes !== b.notes ||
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
    if (
      a.coverage_template_name_snapshot !==
      other.coverage_template_name_snapshot
    )
      details.push(`Coverage template “${a.coverage_template_name_snapshot}”`);
    if (printedShift(a) !== printedShift(other)) details.push(printedShift(a));
    else if (a.shift_name_snapshot !== other.shift_name_snapshot)
      details.push(a.shift_name_snapshot);
    else if (a.shift_template_id !== other.shift_template_id)
      details.push(`Different shift template · ${a.shift_name_snapshot}`);
    if (
      a.shift_position_id !== other.shift_position_id &&
      positionLabel(a) === positionLabel(other)
    )
      details.push(`Different position · ${a.position_name_snapshot}`);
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
    if (a.notes !== other.notes)
      details.push(
        !a.notes ? "No note" : other.notes ? "Different note" : "Has note",
      );
  }
  if (other ? holidayChanged(a, other) : a.holiday_name_snapshot)
    details.push(holidayLabel(a));
  const open = isOpen(a);
  return (
    <Link
      className={`diff-magnet${open ? " is-open" : ""}`}
      style={open ? undefined : magnetStyle(a.shift_color_snapshot)}
      to={
        "/?" +
        new URLSearchParams({ id: a.schedule_id, assignment: a.id }).toString()
      }
    >
      <span className="diff-magnet-head">
        <strong>{open ? "Open shift" : employeeLabel(a)}</strong>
        <span className="diff-magnet-pos">{positionWithSlot(a)}</span>
      </span>
      <span className="diff-magnet-meta">
        <span>
          {boardShiftClock(a)} · {formatHours(a.shift_paid_minutes_snapshot)}
        </span>
        {a.locked && <span className="tag">Locked</span>}
      </span>
      {details.length > 0 && (
        <span className="diff-magnet-notes">{details.join(" · ")}</span>
      )}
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
  const settings = useCommandQuery("policy", getSettings);
  const policy = useMemo(
    () =>
      settings.currentData ? policyFromSettings(settings.currentData) : null,
    [settings.currentData],
  );
  const details = useMemo(() => planChoiceDetails(plans), [plans]);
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
  // PTO, eligibility and policy changes can affect both reports without
  // changing either draft's revision.
  useOtherScreenChanges(() => {
    settings.reload();
    left.reload();
    right.reload();
  });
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
            {planLabel(p)} ·{" "}
            {details.get(p.id) ??
              `Created ${formatLocalTimestamp(p.created_at)}`}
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
          {settings.error && (
            <LoadError message={settings.error} onRetry={settings.reload} />
          )}
          {(settings.loading || left.loading || right.loading) && (
            <p role="status">Checking both drafts…</p>
          )}
          {left.error && (
            <LoadError message={left.error} onRetry={left.reload} />
          )}
          {right.error && (
            <LoadError message={right.error} onRetry={right.reload} />
          )}
          {changes && summaryA && summaryB && (
            <>
              <div className="diff-draft-links">
                <Link
                  className="btn btn-sm"
                  to={"/?id=" + encodeURIComponent(a.id)}
                >
                  Open Draft A · {a.name}
                </Link>
                <Link
                  className="btn btn-sm"
                  to={"/?id=" + encodeURIComponent(b.id)}
                >
                  Open Draft B · {b.name}
                </Link>
              </div>
              <div
                className="diff-kpi-strip"
                role="region"
                aria-label="Draft comparison summary"
              >
                {summaryA.map((metricA, i) => {
                  const metricB = summaryB[i]!;
                  const delta =
                    metricA.value !== null && metricB.value !== null
                      ? metricB.value - metricA.value
                      : null;
                  const tone =
                    delta === null || delta === 0
                      ? "is-same"
                      : delta < 0
                        ? "is-better"
                        : "is-worse";
                  return (
                    <div key={metricA.label} className="diff-kpi-card">
                      <span className="diff-kpi-label">{metricA.label}</span>
                      <div className="diff-kpi-values display">
                        <span title={`Draft A: ${metricA.display}`}>
                          {metricA.display}
                        </span>
                        <span className="diff-kpi-arrow" aria-hidden="true">
                          →
                        </span>
                        <strong title={`Draft B: ${metricB.display}`}>
                          {metricB.display}
                        </strong>
                      </div>
                      {delta !== null && (
                        <span className={`diff-kpi-delta ${tone}`}>
                          {delta === 0
                            ? "No change"
                            : `B ${metricA.formatDelta(delta)}`}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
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
                      <td className="display">
                        {displayLocalDateWithWeekday(r.date)}
                      </td>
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
