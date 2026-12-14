import { desktopInvoke, readCommandResult } from "./ipc";
import { getSchedule, listAssignments, type Schedule } from "./schedules";
export type ValidationCode =
  | "invalid_schedule_state"
  | "corrupt_assignment_state"
  | "duplicate_schedule_slot"
  | "incomplete_schedule_slots"
  | "assignment_outside_schedule_range"
  | "invalid_assignment_interval"
  | "assignment_paid_time_mismatch"
  | "lunch_policy_violation"
  | "missing_reference"
  | "hard_rule_data_incomplete"
  | "approved_pto_conflict"
  | "availability_hard_conflict"
  | "explicit_availability_missing"
  | "employee_restriction_conflict"
  | "shift_template_restriction_conflict"
  | "position_restriction_conflict"
  | "day_shift_ineligible"
  | "evening_shift_ineligible"
  | "night_shift_ineligible"
  | "ortho_or_ineligible"
  | "inactive_or_archived_employee_assigned"
  | "weekend_ineligible"
  | "holiday_ineligible"
  | "validation_input_limit_exceeded"
  | "validation_output_limit_exceeded"
  | "open_shift"
  | "requested_pto_overlap"
  | "preferred_time_mismatch"
  | "preferred_availability_not_met"
  | "weekend_rotation_mismatch"
  | "holiday_group_mismatch"
  | "weekday_availability_missing"
  | "overtime_week_exceeded"
  | "maximum_paid_minutes_exceeded"
  | "full_time_week_minimum_not_met"
  | "part_time_two_week_minimum_not_met"
  | "custom_employee_minimum_not_met"
  | "consecutive_workdays_exceeded"
  | "multiple_shifts_same_day"
  | "assignment_overlap_conflict"
  | "minimum_rest_violation"
  | "recovery_rule_violation"
  | "two_week_anchor_missing"
  | "incomplete_data";

/** Human-friendly titles for all 44 validation rule codes. */
export const validationCodeLabels: Readonly<Record<ValidationCode, string>> = {
  invalid_schedule_state: "Invalid schedule state",
  corrupt_assignment_state: "Invalid shift assignment data",
  duplicate_schedule_slot: "Duplicate coverage slot",
  incomplete_schedule_slots: "Missing coverage slots",
  assignment_outside_schedule_range: "Shift outside schedule dates",
  invalid_assignment_interval: "Invalid shift time interval",
  assignment_paid_time_mismatch: "Paid duration mismatch",
  lunch_policy_violation: "Lunch policy violation",
  missing_reference: "Missing referenced record",
  hard_rule_data_incomplete: "Required eligibility data incomplete",
  approved_pto_conflict: "Approved PTO conflict",
  availability_hard_conflict: "Unavailable / hard-block conflict",
  explicit_availability_missing: "Explicit availability required",
  employee_restriction_conflict: "Employee time or shift-type restriction",
  shift_template_restriction_conflict: "Shift template restriction",
  position_restriction_conflict: "Position restriction",
  day_shift_ineligible: "Day shift ineligible",
  evening_shift_ineligible: "Evening shift ineligible",
  night_shift_ineligible: "Night shift ineligible",
  ortho_or_ineligible: "ORTHO & OR ineligible",
  inactive_or_archived_employee_assigned:
    "Inactive or archived employee assigned",
  weekend_ineligible: "Weekend ineligible",
  holiday_ineligible: "Holiday ineligible",
  validation_input_limit_exceeded: "Validation input limit exceeded",
  validation_output_limit_exceeded: "Validation output limit exceeded",
  open_shift: "Open shift",
  requested_pto_overlap: "Requested PTO overlap",
  preferred_time_mismatch: "Outside preferred time of day",
  preferred_availability_not_met: "Outside preferred availability",
  weekend_rotation_mismatch: "Weekend rotation mismatch",
  holiday_group_mismatch: "Holiday group mismatch",
  weekday_availability_missing: "Weekday availability missing",
  overtime_week_exceeded: "Weekly overtime exceeded",
  maximum_paid_minutes_exceeded: "Maximum paid hours exceeded",
  full_time_week_minimum_not_met: "Full-time weekly minimum not met",
  part_time_two_week_minimum_not_met: "Part-time two-week minimum not met",
  custom_employee_minimum_not_met: "Employee minimum target not met",
  consecutive_workdays_exceeded: "Consecutive workdays exceeded",
  multiple_shifts_same_day: "Multiple shifts on the same day",
  assignment_overlap_conflict: "Overlapping shift assignments",
  minimum_rest_violation: "Minimum rest between shifts not met",
  recovery_rule_violation: "Post-shift recovery time not met",
  two_week_anchor_missing: "Two-week pay period anchor missing",
  incomplete_data: "Incomplete rule data",
};

export function validationCodeLabel(code: ValidationCode): string {
  return validationCodeLabels[code] ?? code.replaceAll("_", " ");
}

export type Severity = "error" | "warning";
export interface Finding {
  readonly id: string;
  readonly code: ValidationCode;
  readonly severity: Severity;
  readonly schedule_id: string;
  readonly employee_id: string | null;
  readonly assignment_id: string | null;
  readonly counterpart_assignment_id: string | null;
  readonly operational_date: string | null;
  readonly actual_datetime: string | null;
  readonly message: string;
  readonly context: Readonly<Record<string, unknown>>;
}
export interface ValidationResult {
  readonly schedule_id: string;
  readonly findings: readonly Finding[];
  readonly error_count: number;
  readonly warning_count: number;
  readonly truncated: boolean;
  readonly complete: boolean;
  readonly codes: readonly {
    readonly code: ValidationCode;
    readonly severity: Severity;
    readonly message: string;
  }[];
}
// A complete check can still have an employee- or schedule-wide error.
// Coverage calculations only subtract errors mapped to individual shifts.
export function provisionalCoverage(result: ValidationResult | null) {
  return (
    !result?.complete ||
    result.truncated ||
    result.findings.some(
      (finding) =>
        finding.severity === "error" &&
        !finding.assignment_id &&
        !finding.counterpart_assignment_id,
    )
  );
}

export const validateSchedule = (id: string) =>
  desktopInvoke<ValidationResult>("validate_schedule", { request: { id } });

/** The assignment list is revision-bound, but validation uses a separate
 * snapshot. Recheck the selected schedule after both reads have finished. */
export async function loadReviewedAssignments(
  plan: Schedule,
  carryInDate?: string,
) {
  const [rows, validation] = await Promise.all([
    listAssignments(plan.id, carryInDate, plan.revision).then(
      readCommandResult,
    ),
    validateSchedule(plan.id).then(readCommandResult),
  ]);
  const latest = readCommandResult(await getSchedule(plan.id));
  if (
    latest.revision !== plan.revision ||
    latest.status !== plan.status ||
    latest.archived_at
  )
    throw new Error(
      carryInDate
        ? "The previous schedule changed. Reopen the board to choose a current final."
        : "A draft changed. Reopen the comparison.",
    );
  return { rows, validation };
}

export interface FinalizationOutcome {
  readonly schedule: Schedule;
  readonly validation: ValidationResult | null;
  readonly open_shift_count: number;
}
export const finalizeSchedule = (
  scheduleId: string,
  expectedRevision: number,
  acknowledgedWarningIds: readonly string[] | null,
) =>
  desktopInvoke<FinalizationOutcome>("finalize_schedule", {
    request: {
      schedule_id: scheduleId,
      expected_revision: expectedRevision,
      acknowledged_warning_ids: acknowledgedWarningIds,
    },
  });

export interface AssignmentIssue {
  readonly openOnly: boolean;
  readonly severity: Severity;
  readonly labels: readonly string[];
  readonly messages: readonly string[];
}

// A finding can identify neither, one, or both shifts in a pair.
export function affectedAssignments(finding: Finding): string[] {
  const first = finding.assignment_id;
  const other = finding.counterpart_assignment_id;
  if (!first) return other ? [other] : [];
  return other && other !== first ? [first, other] : [first];
}

// An overlap or rest violation applies to both shifts in the pair.
export function blockingAssignments(report: ValidationResult) {
  const blocked = new Map<string, { severity: "error" }>();
  for (const finding of report.findings) {
    if (finding.severity !== "error") continue;
    for (const id of affectedAssignments(finding)) {
      blocked.set(id, { severity: "error" });
    }
  }
  return blocked;
}

export function indexAssignmentIssues(
  report: ValidationResult | null,
): ReadonlyMap<string, AssignmentIssue> {
  const issues = new Map<
    string,
    {
      severity: Severity;
      openOnly: boolean;
      labels: string[];
      messages: string[];
    }
  >();
  for (const finding of report?.findings ?? []) {
    const label = validationCodeLabel(finding.code);
    for (const id of affectedAssignments(finding)) {
      const issue = issues.get(id);
      if (!issue) {
        issues.set(id, {
          severity: finding.severity,
          openOnly: finding.code === "open_shift",
          labels: [label],
          messages: [finding.message],
        });
        continue;
      }
      if (finding.code !== "open_shift") issue.openOnly = false;
      if (finding.severity === "error") issue.severity = "error";
      if (!issue.labels.includes(label)) {
        if (finding.severity === "error") issue.labels.unshift(label);
        else issue.labels.push(label);
      }
      if (!issue.messages.includes(finding.message))
        issue.messages.push(finding.message);
    }
  }
  return issues;
}
