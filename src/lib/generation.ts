import {
  desktopInvoke,
  unreachableResult,
  type AppError,
  type CommandResult,
} from "./ipc";
import { editorFindingLabels } from "./editorText";
import type { HistoryState } from "./scheduleEditor";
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
interface Person {
  readonly id: string;
  readonly display_name: string;
}
/** The planned openings of one workweek, limited to the chosen dates. */
export interface WeekSupply {
  readonly start_date: string;
  readonly end_exclusive: string;
  /** Every day of the week lies inside the chosen dates. */
  readonly complete: boolean;
  readonly shift_count: number;
  readonly paid_minutes: number;
}
export interface TimeOffSummary {
  readonly entry_count: number;
  /** First and last date of these entries, or null when there are none. */
  readonly start_date: string | null;
  readonly end_date: string | null;
  /** Each person once, by name. */
  readonly employees: readonly Person[];
}
/** What a new schedule for these dates is made from, before generating it. */
export interface GenerationReadiness {
  readonly weeks: readonly WeekSupply[];
  /** What the active employees' minimums add up to in one week. */
  readonly weekly_minimums: {
    /** Two-week minimums count for half. */
    readonly paid_minutes: number;
    readonly employee_count: number;
    /** People whose minimum is a number of shifts, not hours. */
    readonly shift_minimum_employee_count: number;
  };
  readonly night_shift_count: number;
  readonly night_employees: readonly Person[];
  readonly rules: {
    readonly workweek_start_weekday: string;
    readonly max_consecutive_workdays: number;
    readonly quick_turnaround_rule_enabled: boolean;
    readonly minimum_rest_minutes_between_shifts: number;
    readonly weekly_overtime_threshold_minutes: number;
  };
  /** Approved time off touching the chosen dates. It blocks a shift. */
  readonly approved_time_off: TimeOffSummary;
  /** Waiting requests touching the chosen dates. Generation works around them
   *  where it can, but they block nothing. */
  readonly requested_time_off: TimeOffSummary;
  /** The other waiting requests, wholly before or after the chosen dates. */
  readonly requested_time_off_elsewhere: TimeOffSummary;
  /** The unarchived schedule that ends last before the chosen dates begin.
   *  Generation starts everyone's hours and rest from zero and does not read
   *  it; only a review looks across schedules. */
  readonly previous_schedule: {
    readonly id: string;
    readonly name: string;
    readonly status: "draft" | "final";
    readonly start_date: string;
    readonly end_date: string;
    /** Days without a schedule in between. Zero follows on directly. */
    readonly gap_days: number;
    /** Its assigned shifts that end on or after the first chosen date. */
    readonly late_shift_count: number;
  } | null;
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
type JsonValue =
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
/** Why a rebuild gave a shift to someone else. */
export type RebuildReason =
  | "made_room"
  | "minimum_hours"
  | "not_active"
  | "open_filled"
  | "overtime"
  | "requested_time_off"
  | "rules_broken"
  | "set_shift";
/** `null`: "Open → Ben Okafor" already says it. */
export const rebuildReasonLabels: Record<RebuildReason, string | null> = {
  made_room: "Makes room to fill another shift",
  minimum_hours: "Goes to someone short of their minimum",
  not_active: "The person is no longer active",
  open_filled: null,
  overtime: "Avoids overtime",
  requested_time_off: "The person asked for the time off",
  rules_broken: "The rules no longer allow the person",
  set_shift: "Fits a set schedule",
};
export interface RebuildChange {
  readonly assignment_id: string;
  readonly schedule_date: string;
  /** Null when the shift was open. */
  readonly before_employee_id: string | null;
  readonly before_employee_name: string | null;
  /** A rebuild never opens a shift, so there is always a new person. */
  readonly after_employee_id: string;
  readonly after_employee_name: string;
  readonly reason: RebuildReason;
  /** The broken rules behind `rules_broken`; see `exclusionLabels`. */
  readonly exclusions: readonly string[];
  /** The note stays on the shift, so the new person takes it over. */
  readonly has_note: boolean;
}
/** A filled shift that breaks a rule for the person who holds it after the
 *  rebuild, because it is locked or because nobody else can take it. */
export interface RebuildProblem {
  readonly assignment_id: string;
  readonly schedule_date: string;
  readonly employee_id: string | null;
  readonly employee_name: string | null;
  readonly locked: boolean;
  readonly inactive: boolean;
  readonly exclusions: readonly string[];
}
export interface RebuildResult {
  readonly schedule: Schedule;
  /** The new plan would have been worse, so the draft was left as it is. */
  readonly kept_previous: boolean;
  readonly changed_count: number;
  readonly open_after: number;
  readonly changes: readonly RebuildChange[];
  readonly problems: readonly RebuildProblem[];
  readonly history: HistoryState;
  readonly warnings: GenerationResult["warnings"];
  readonly warning_counts: GenerationResult["warning_counts"];
  readonly total_warning_count: number;
  readonly details_truncated: boolean;
  readonly partial_minimum_periods: readonly PartialMinimumPeriod[];
  readonly diagnostics: GenerationResult["diagnostics"];
}
interface RebuildRequest {
  readonly schedule_id: string;
  readonly expected_schedule_revision: number;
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
/** Rebuilds a draft around its locked shifts, as one step to undo. */
export const rebuildSchedule = (request: RebuildRequest) =>
  desktopInvoke<RebuildResult>("rebuild_schedule", { request });
