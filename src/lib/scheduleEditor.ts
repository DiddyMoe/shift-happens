import { desktopInvoke } from "./ipc";
import type { Assignment, Schedule } from "./schedules";
export type EditorAction =
  | { readonly kind: "assign"; readonly employee_id: string }
  | { readonly kind: "open" }
  | { readonly kind: "note"; readonly notes: string | null }
  | { readonly kind: "lock" }
  | { readonly kind: "unlock" };
export type Direction = "undo" | "redo";
export interface Finding {
  readonly code: string;
  readonly warning_id: string;
  readonly context: Readonly<Record<string, unknown>>;
  readonly source_ids: readonly string[];
  readonly omitted_source_id_count: number;
}
export interface Projection {
  readonly employee_id: string;
  readonly metric: "paid_minutes" | "assignment_count";
  readonly period_start: string;
  readonly period_end_exclusive: string;
  readonly complete: boolean;
  readonly before: number;
  readonly after: number;
  readonly required: number | null;
  readonly shortfall_before: number;
  readonly shortfall_after: number;
}
export interface Analysis {
  readonly status: "eligible" | "blocked" | "requires_confirmation";
  readonly blockers: readonly Finding[];
  readonly warnings: readonly Finding[];
  readonly projected_paid_minutes: number;
  readonly projected_assignment_count: number;
  readonly weekly_paid_minutes: number;
  readonly weekly_overtime_minutes: number;
  /** Paid minutes the shift adds, after time shared with the person's other shifts. */
  readonly added_paid_minutes: number;
  readonly workweek_start: string | null;
  readonly workweek_end_exclusive: string | null;
  readonly workweek_complete: boolean;
  readonly source_paid_minutes: number | null;
  readonly source_assignment_count: number | null;
  readonly minimum: Projection | null;
  readonly source_minimum: Projection | null;
}
export interface Candidate extends Analysis {
  readonly employee_id: string;
  readonly display_name: string;
  readonly details_deferred: boolean;
}
export interface Candidates {
  readonly schedule_id: string;
  readonly assignment_id: string;
  readonly assignment_revision: number;
  readonly schedule_revision: number;
  readonly setting_revisions: Readonly<Record<string, number>>;
  readonly candidates: readonly Candidate[];
  readonly open: Analysis;
}
type EditorActionKind =
  EditorAction["kind"] | "swap" | "assign_pair" | "rebuild";
export interface Head {
  readonly entry_id: string;
  readonly assignment_id: string;
  readonly direction: Direction;
  readonly expected_assignment_revision: number;
  readonly expected_schedule_revision: number;
  readonly action: EditorActionKind;
  readonly secondary_assignment_id: string | null;
  readonly expected_secondary_assignment_revision: number | null;
  readonly summary: string | null;
}
export interface HistoryState {
  readonly undo: Head | null;
  readonly redo: Head | null;
  /** The retained starting state followed by each edit in order. */
  readonly step_ids: readonly string[];
  readonly undo_count: number;
  readonly redo_count: number;
  readonly unavailable: boolean;
}
export interface CallOffWindow {
  readonly employee_id: string;
  readonly start: string;
  readonly end: string;
}
export interface ActionRequest {
  readonly call_off?: CallOffWindow | undefined;
  readonly schedule_id: string;
  readonly assignment_id: string;
  readonly expected_assignment_revision: number;
  readonly expected_schedule_revision: number;
  readonly action: EditorAction;
  readonly acknowledged_warning_ids: readonly string[] | null;
}
export interface SwapRequest {
  readonly schedule_id: string;
  readonly first_assignment_id: string;
  readonly second_assignment_id: string;
  readonly expected_first_assignment_revision: number;
  readonly expected_second_assignment_revision: number;
  readonly expected_schedule_revision: number;
  readonly acknowledged_warning_ids: readonly string[] | null;
}
export interface PairLeg {
  readonly assignment_id: string;
  readonly expected_assignment_revision: number;
  readonly employee_id: string;
}
/** Assigns two shifts as one change: one confirmation, one undo. */
export interface PairRequest {
  readonly call_off?: CallOffWindow | undefined;
  readonly schedule_id: string;
  readonly expected_schedule_revision: number;
  readonly first: PairLeg;
  readonly second: PairLeg;
  readonly acknowledged_warning_ids: readonly string[] | null;
}
export interface ReplayRequest extends Omit<Head, "action" | "summary"> {
  readonly schedule_id: string;
  readonly acknowledged_warning_ids: readonly string[] | null;
}
export interface EditorOutcome {
  readonly schedule: Schedule;
  readonly assignment: Omit<Assignment, "operational_day_label">;
  readonly secondary_assignment: Omit<
    Assignment,
    "operational_day_label"
  > | null;
  readonly history: HistoryState;
  readonly analysis: Analysis;
  readonly action: EditorAction | null;
  readonly replay: {
    readonly entry_id: string;
    readonly direction: Direction;
    readonly target_employee_id: string | null;
    readonly target_open: boolean;
    readonly expected_assignment_revision: number;
    readonly expected_schedule_revision: number;
    readonly secondary_assignment_id: string | null;
    readonly expected_secondary_assignment_revision: number | null;
    /** Null unless this was a step through a rebuild. */
    readonly rebuild: {
      /** The other shifts put back. */
      readonly other_assignments: readonly Omit<
        Assignment,
        "operational_day_label"
      >[];
      /** Shifts now open because their person is archived or deleted. */
      readonly left_open_count: number;
      /** Shifts put back that break a rule by now; see `exclusionLabels`. */
      readonly problems: readonly {
        readonly assignment_id: string;
        readonly inactive: boolean;
        readonly exclusions: readonly string[];
      }[];
    } | null;
  } | null;
}
export const getCandidates = (
  scheduleId: string,
  assignmentId: string,
  employeeId?: string,
) =>
  desktopInvoke<Candidates>("get_assignment_candidates", {
    request: {
      schedule_id: scheduleId,
      assignment_id: assignmentId,
      employee_id: employeeId,
    },
  });
export const getHistory = (scheduleId: string) =>
  desktopInvoke<HistoryState & { readonly schedule: Schedule }>(
    "get_editor_history",
    {
      request: { schedule_id: scheduleId },
    },
  );
/** The kind of edit that was saved, or that Undo or Redo stepped through. */
export function savedKind({
  action,
  replay,
  history,
}: EditorOutcome): EditorActionKind | undefined {
  if (!replay) return action?.kind;
  // The entry just applied is at the head of the opposite stack.
  const head = replay.direction === "undo" ? history.redo : history.undo;
  return head?.entry_id === replay.entry_id ? head.action : undefined;
}
// Notes and locks do not affect staffing or rule inputs.
function keepsFindings(outcome: EditorOutcome) {
  const kind = savedKind(outcome);
  return kind === "note" || kind === "lock" || kind === "unlock";
}

export const restoreDraftSnapshot = (request: {
  schedule_id: string;
  expected_schedule_revision: number;
  assignments: Readonly<Record<string, string | null>>;
}) =>
  desktopInvoke<{ applied: number; skipped: number; history: HistoryState }>(
    "restore_draft_snapshot",
    { request },
  );

export const editAssignment = (request: ActionRequest) =>
  desktopInvoke<EditorOutcome>(
    "edit_schedule_assignment",
    { request },
    keepsFindings,
  );
export const swapAssignments = (request: SwapRequest) =>
  desktopInvoke<EditorOutcome>("swap_schedule_assignments", { request });
export const assignPair = (request: PairRequest) =>
  desktopInvoke<EditorOutcome>("edit_schedule_assignment_pair", { request });
export const replayAssignment = (request: ReplayRequest) =>
  desktopInvoke<EditorOutcome>(
    "replay_schedule_assignment",
    { request },
    keepsFindings,
  );
export interface AddShiftRequest {
  readonly schedule_id: string;
  readonly expected_schedule_revision: number;
  /** A new lowercase UUID. Resending it after warnings keeps their IDs. */
  readonly assignment_id: string;
  readonly schedule_date: string;
  readonly shift_position_id: string;
  readonly shift_template_id: string;
  /** The whole shift falls on the day after `schedule_date`. */
  readonly starts_next_day: boolean;
  readonly employee_id: string | null;
  readonly acknowledged_warning_ids: readonly string[] | null;
}
export interface RemovedShift {
  readonly schedule: Schedule;
  readonly assignment_id: string;
  readonly history: HistoryState;
}
export const addShift = (request: AddShiftRequest) =>
  desktopInvoke<EditorOutcome>("add_schedule_shift", { request });
export const removeShift = (request: {
  readonly schedule_id: string;
  readonly expected_schedule_revision: number;
  readonly assignment_id: string;
  readonly expected_assignment_revision: number;
}) => desktopInvoke<RemovedShift>("remove_schedule_shift", { request });
