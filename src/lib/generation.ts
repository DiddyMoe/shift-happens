import {
  desktopInvoke,
  unreachableResult,
  type AppError,
  type CommandResult,
} from "./ipc";
import { editorFindingLabels } from "./editorText";
import type { Schedule } from "./schedules";

/** A read or generation result as either its data or the error to show. */
export function commandOutcome<T>(
  result: CommandResult<T>,
): { data: T; error: null } | { data: null; error: AppError } {
  switch (result.status) {
    case "success":
    case "no_change":
      return { data: result.data, error: null };
    case "canceled":
    case "requires_overwrite":
    case "requires_confirmation":
      return {
        data: null,
        error: {
          code: "invalid_acknowledgement",
          message: "This action requires explicit confirmation.",
          context: {},
        },
      };
    case "validation_error":
    case "stale_revision":
    case "blocked":
    case "failure":
      return { data: null, error: result.error };
    default:
      return unreachableResult(result);
  }
}

export interface PartialMinimumPeriod {
  readonly period: "week" | "two_week";
  readonly start_date: string;
  readonly end_exclusive: string;
  readonly employee_count: number;
}
export interface GenerationReadiness {
  readonly adjusted_dates: readonly string[];
  readonly capacity: {
    paid_minutes: number;
    peak: number;
    daily_shortfalls: { date: string; open: number }[];
    gaps: { at: string; required: number; coverage_dates: string[] }[];
  };
  readonly active_employee_count: number;
  readonly planned_slot_count: number;
  readonly candidate_evaluation_count: number;
  readonly current_setting_revision: number;
  readonly two_week_anchor_required: boolean;
  readonly two_week_anchor_date: string | null;
  readonly partial_minimum_periods: readonly PartialMinimumPeriod[];
}
export type GenerationCode =
  | "candidate_eligibility_data_incomplete"
  | "generation_warning_output_limit_exceeded"
  | "open_shift_no_qualifying_candidate"
  | "overtime_avoidance_failed"
  | "preferred_availability_not_met"
  | "preferred_time_mismatch"
  | "requested_pto_avoidance_failed"
  | "soft_rule_data_incomplete";
export const warningLabels: Record<GenerationCode, string> = {
  candidate_eligibility_data_incomplete:
    "Some employees couldn't be checked for eligibility",
  generation_warning_output_limit_exceeded:
    "Warning list was cut off at the limit",
  open_shift_no_qualifying_candidate:
    "Left open — no eligible employee was available",
  overtime_avoidance_failed: "Assigned with weekly overtime",
  preferred_availability_not_met: "Outside preferred availability",
  preferred_time_mismatch: "Outside preferred time of day",
  requested_pto_avoidance_failed: "Assigned during requested PTO",
  soft_rule_data_incomplete: "Some preference data couldn't be checked",
};
/** Why generation passed over an employee for a shift it left open. */
export const exclusionLabels: Readonly<Record<string, string>> = {
  ...editorFindingLabels,
  same_day_assignment: "Already working another shift that day",
  minimum_rest_not_met: "Too little rest between shifts",
  recovery_not_met: "Too little recovery time after a shift",
  consecutive_workday_limit: "Would pass the consecutive workday limit",
};
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export interface GenerationWarning {
  readonly code: GenerationCode;
  readonly warning_id: string;
  readonly context: {
    readonly slot?: {
      readonly schedule_date: string;
      /** Null for a one-off extra shift that belongs to no coverage item. */
      readonly coverage_item_id: string | null;
      readonly coverage_template_id: string;
      readonly slot_index: number;
      readonly actual_start: string;
      readonly actual_end: string;
    };
    readonly employee_id?: string | null;
    readonly facts?: { readonly [key: string]: JsonValue };
  };
  readonly source_ids: readonly string[];
  readonly omitted_source_id_count: number;
}
export interface GenerationResult {
  readonly schedule: Schedule;
  readonly assignment_count: number;
  readonly assigned_count: number;
  readonly open_count: number;
  readonly made_current: boolean;
  readonly warnings: readonly GenerationWarning[];
  readonly warning_counts: Readonly<Partial<Record<GenerationCode, number>>>;
  readonly total_warning_count: number;
  readonly details_truncated: boolean;
  readonly partial_minimum_periods: readonly PartialMinimumPeriod[];
  readonly diagnostics: {
    readonly source_row_count: number;
    readonly preflight_sql_read_count: number;
    readonly expanded_interval_count: number;
    readonly candidate_evaluation_count: number;
    readonly elapsed_milliseconds: number;
  };
}
export interface GenerateScheduleRequest {
  readonly name: string;
  readonly start_date: string;
  readonly end_date: string;
  readonly make_current: boolean;
  readonly expected_current_setting_revision: number | null;
}
export const getGenerationReadiness = (start_date: string, end_date: string) =>
  desktopInvoke<GenerationReadiness>("get_generation_readiness", {
    request: { start_date, end_date },
  });
export const generateSchedule = (request: GenerateScheduleRequest) =>
  desktopInvoke<GenerationResult>("generate_schedule", { request });
