import { isOpen } from "../lib/board";
import type { Employee } from "../lib/employees";
import type { Assignment } from "../lib/schedules";
import {
  paidOnce,
  workweekRange,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";

export interface DraftSnapshot {
  readonly id: string;
  readonly label: string;
  readonly openCount: number;
  readonly lockedCount: number;
  readonly overtimeMinutes: number;
  readonly nightSpread: number;
  readonly assignmentsById: ReadonlyMap<string, string | null>;
}

export function computeDraftMetrics(
  rows: readonly Assignment[],
  policy: SchedulingPolicy | undefined,
  employeesById?: ReadonlyMap<string, Employee>,
): Omit<DraftSnapshot, "id" | "label" | "assignmentsById"> {
  const openCount = rows.filter(isOpen).length;
  const lockedCount = rows.filter((r) => r.locked).length;
  const otLimit = policy?.weeklyOvertimeThresholdMinutes ?? 40 * 60;
  const weekStart = policy?.workweekStart ?? "sunday";

  const byPerson = new Map<string, Assignment[]>();
  const nightCounts = new Map<string, number>();
  // Include night-eligible active staff with 0 nights so nightSpread catches 0-vs-4 disparities.
  if (employeesById) {
    for (const emp of employeesById.values()) {
      if (emp.can_work_night_shift) nightCounts.set(emp.id, 0);
    }
  }
  for (const row of rows) {
    if (!row.assigned_employee_id) continue;
    const list = byPerson.get(row.assigned_employee_id) ?? [];
    list.push(row);
    byPerson.set(row.assigned_employee_id, list);
    if (row.shift_night_snapshot) {
      nightCounts.set(
        row.assigned_employee_id,
        (nightCounts.get(row.assigned_employee_id) ?? 0) + 1,
      );
    }
  }

  let overtimeMinutes = 0;
  for (const shifts of byPerson.values()) {
    const paid = paidOnce(shifts);
    const byWeek = new Map<string, number>();
    for (const s of shifts) {
      const range = workweekRange(s.schedule_date, weekStart);
      if (!range) continue;
      byWeek.set(range.start, (byWeek.get(range.start) ?? 0) + paid(s));
    }
    for (const mins of byWeek.values()) {
      if (mins > otLimit) overtimeMinutes += mins - otLimit;
    }
  }

  const nights = [...nightCounts.values()];
  const nightSpread =
    nights.length >= 2 ? Math.max(...nights) - Math.min(...nights) : 0;

  return { openCount, lockedCount, overtimeMinutes, nightSpread };
}
