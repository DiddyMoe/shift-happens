import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { employeeLabel, isOpen, positionLabel } from "../lib/board";
import { listEmployees } from "../lib/employees";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { moveDate } from "../lib/localDate";
import {
  getCurrentSchedule,
  listAssignments,
  listSchedules,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { staffLabels } from "../lib/staffLabels";
import { periodLabel } from "../year/yearPlan";

/** One worked shift, in the current schedule or just outside it. */
export interface WorkedShift extends Pick<
  Assignment,
  | "actual_start_datetime"
  | "actual_end_datetime"
  | "shift_recovery_snapshot"
  | "assignment_source"
> {
  readonly date: string;
  /** Null for a shift of the schedule before or after this one. */
  readonly position: string | null;
  readonly where: "before" | "here" | "after";
}

export interface Person {
  readonly id: string;
  readonly name: string;
  readonly shifts: readonly WorkedShift[];
  /** Days worked, with those that lead into and follow the schedule. */
  readonly days: readonly string[];
}

/** Whether the final schedule next to this one is part of the counts. */
export type Neighbor = "counted" | "none" | "several" | "failed";

export interface Roster {
  readonly schedule: Schedule;
  /** "Jan 3 – Jan 30" */
  readonly dates: string;
  readonly people: readonly Person[];
  readonly before: Neighbor;
  readonly after: Neighbor;
  /** Shifts placed by hand, which no rest rule applies to. */
  readonly byHand: number;
  /** The full name shown in a list. */
  readonly name: (id: string) => string;
  /** What to call someone in a sentence. */
  readonly shortName: (id: string) => string;
}

type EdgeShift = Pick<
  Assignment,
  | "assigned_employee_id"
  | "employee_display_name_snapshot"
  | "employee_first_name_snapshot"
  | "employee_last_name_snapshot"
  | "roster_label"
  | "schedule_date"
  | "actual_start_datetime"
  | "actual_end_datetime"
  | "shift_recovery_snapshot"
  | "assignment_source"
>;
/** The nearest week of the final schedule before or after this one, and how
 * many days in a row each person works up to the date where they meet. */
interface Edge {
  readonly shifts: readonly EdgeShift[];
  readonly runs: Readonly<Record<string, { readonly work: number }>>;
}
const noEdge: Edge = { shifts: [], runs: {} };

async function loadEdge(
  finals: readonly Schedule[],
  previous: boolean,
): Promise<{ state: Neighbor; edge: Edge }> {
  const [schedule, another] = finals;
  if (!schedule) return { state: "none", edge: noEdge };
  if (another) return { state: "several", edge: noEdge };
  try {
    const edge = readCommandResult(
      await desktopInvoke<Edge>("get_boundary_shifts", {
        request: {
          schedule: { id: schedule.id, expected_revision: schedule.revision },
          previous,
        },
      }),
    );
    return { state: "counted", edge };
  } catch {
    // The page says these shifts are missing. The schedule itself still counts.
    return { state: "failed", edge: noEdge };
  }
}

async function loadRoster(
  schedule: Schedule,
  schedules: readonly Schedule[],
): Promise<Roster> {
  const finals = schedules.filter(
    (s) => s.status === "final" && !s.archived_at && s.id !== schedule.id,
  );
  const dayBefore = moveDate(schedule.start_date, -1);
  const dayAfter = moveDate(schedule.end_date, 1);
  const [all, employees, before, after] = await Promise.all([
    listAssignments(schedule.id, undefined, schedule.revision).then(
      readCommandResult,
    ),
    listEmployees("all", null, "", { omit_notes: true }).then(
      readCommandResult,
    ),
    loadEdge(
      finals.filter((s) => s.end_date === dayBefore),
      true,
    ),
    loadEdge(
      finals.filter((s) => s.start_date === dayAfter),
      false,
    ),
  ]);
  const rows = all.filter((row) => !isOpen(row));
  const labels = staffLabels(
    employees,
    rows,
    before.edge.shifts,
    after.edge.shifts,
  );
  const names = new Map<string, string>();
  const shifts = new Map<string, WorkedShift[]>();
  const add = (
    row: EdgeShift,
    display: string | null | undefined,
    position: string | null,
    where: WorkedShift["where"],
  ) => {
    const id = row.assigned_employee_id;
    if (!id) return;
    if (!names.has(id))
      names.set(id, display ? labels.label(id, display) : "Employee");
    const list = shifts.get(id) ?? [];
    shifts.set(id, list);
    list.push({
      actual_start_datetime: row.actual_start_datetime,
      actual_end_datetime: row.actual_end_datetime,
      shift_recovery_snapshot: row.shift_recovery_snapshot,
      assignment_source: row.assignment_source,
      date: row.schedule_date,
      position,
      where,
    });
  };
  for (const row of rows)
    add(row, employeeLabel(row), positionLabel(row), "here");
  for (const row of before.edge.shifts)
    add(row, row.employee_display_name_snapshot, null, "before");
  for (const row of after.edge.shifts)
    add(row, row.employee_display_name_snapshot, null, "after");

  const people = [...shifts].map(([id, list]): Person => {
    const days = new Set(list.map((shift) => shift.date));
    // A run can reach further back than the week of shifts loaded.
    for (let n = before.edge.runs[id]?.work ?? 0; n > 0; n--)
      days.add(moveDate(schedule.start_date, -n));
    for (let n = after.edge.runs[id]?.work ?? 0; n > 0; n--)
      days.add(moveDate(schedule.end_date, n));
    return { id, name: names.get(id)!, shifts: list, days: [...days] };
  });
  // Someone with no shifts can still be short of the hours they are due.
  for (const e of employees)
    if (!e.archived_at && !names.has(e.id))
      names.set(e.id, labels.label(e.id, e.display_name));
  const short = shortNames(
    [...names].map(([id, display_name]) => ({ id, display_name })),
  );
  return {
    schedule,
    dates: periodLabel({ start: schedule.start_date, end: schedule.end_date }),
    people,
    before: before.state,
    after: after.state,
    byHand: rows.filter(
      (row) => row.assigned_employee_id && row.assignment_source === "manual",
    ).length,
    name: (id) => names.get(id) ?? "Employee",
    shortName: (id) => short.get(id) ?? "Employee",
  };
}

async function load() {
  const [current, schedules] = await Promise.all([
    getCurrentSchedule().then(readCommandResult),
    listSchedules().then(readCommandResult),
  ]);
  return {
    schedules,
    roster:
      current.kind === "current"
        ? await loadRoster(current.schedule, schedules)
        : null,
  };
}

/** The current schedule, with the shifts that touch it on either side. */
export function useCurrentRoster() {
  const query = useAsyncQuery("current-roster", load);
  useOtherScreenChanges(query.reload);
  return query;
}
