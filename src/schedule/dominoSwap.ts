import type { AssignmentIndex } from "../lib/board";
import type { Employee } from "../lib/employees";
import { localWeekday, parseLocalDate } from "../lib/localDate";
import { isActive } from "../lib/records";
import type { Candidates } from "../lib/scheduleEditor";
import type { Assignment } from "../lib/schedules";
import {
  computeCandidateRestContext,
  paidOnce,
  prepareRestCalculation,
  workweekRange,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";

export interface DominoChain {
  readonly id: string;
  readonly empAId: string;
  readonly empAName: string;
  readonly aWeeklyBefore: number;
  readonly aWeeklyAfter: number;
  readonly shiftA: Assignment;
  readonly empBId: string;
  readonly empBName: string;
  readonly bWeeklyBefore: number;
  readonly bWeeklyAfter: number;
  readonly reason: string;
}

function employeeMatchesShiftBasics(emp: Employee, shift: Assignment): boolean {
  if (!isActive(emp)) return false;
  if (emp.requires_explicit_availability) return false;
  if (shift.shift_night_snapshot && !emp.can_work_night_shift) return false;
  if (shift.shift_category_snapshot === "day" && !emp.can_work_day_shift)
    return false;
  if (
    shift.shift_category_snapshot === "evening" &&
    !emp.can_work_evening_shift
  )
    return false;
  if (shift.shift_category_snapshot === "night" && !emp.can_work_night_shift)
    return false;
  if (
    shift.position_seed_key_snapshot === "position_ortho_or" &&
    !emp.can_work_ortho_or
  )
    return false;
  if (shift.holiday_name_snapshot && !emp.can_work_holidays) return false;
  const parsed = parseLocalDate(shift.schedule_date);
  if (parsed.ok) {
    const wd = localWeekday(parsed.value);
    const isWeekend = wd === 0 || wd === 6;
    if (isWeekend && !emp.can_work_weekends) return false;
    if (!isWeekend && !emp.can_work_weekdays) return false;
  }
  return true;
}

function restBelowMinimum(
  rest: { restBeforeMinutes: number | null; restAfterMinutes: number | null },
  minimum: number,
): boolean {
  return (
    (rest.restBeforeMinutes !== null && rest.restBeforeMinutes < minimum) ||
    (rest.restAfterMinutes !== null && rest.restAfterMinutes < minimum)
  );
}

// One person's paid minutes in the workweek. Time two of their shifts share
// is paid once, as in every other hours total.
function weekPaidMinutes(
  shifts: readonly Assignment[],
  weekKey: string,
  policy: SchedulingPolicy,
): number {
  const paid = paidOnce(shifts);
  let total = 0;
  for (const s of shifts) {
    if (
      workweekRange(s.schedule_date, policy.workweekStart)?.start === weekKey
    ) {
      total += paid(s);
    }
  }
  return total;
}

function heldBy(shift: Assignment, employeeId: string): Assignment {
  return { ...shift, assigned_employee_id: employeeId, open_shift: false };
}

/**
 * Suggests 2-step domino chains without overtime when direct assignment of
 * `target` has no clean eligible candidates (or only overtime-triggering fits):
 *   Step 1: Employee B covers an unlocked shift `shiftA` currently held by Employee A
 *   Step 2: Employee A (now relieved of `shiftA`) takes `target`
 * This is only a pre-filter. Applying a chain saves both steps as one change,
 * and the server's analysis decides what blocks or needs confirmation.
 */
export function findDominoChains(
  target: Assignment,
  candidateRead: Candidates | null,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
  maxChains = 2,
): readonly DominoChain[] {
  if (!candidateRead || target.locked) return [];

  const targetWeek =
    workweekRange(target.schedule_date, policy.workweekStart)?.start ?? "";
  if (!targetWeek) return [];
  const targetRestCalc = prepareRestCalculation(target, policy);
  const otLimit = policy.weeklyOvertimeThresholdMinutes;

  // Focus on candidates who have NO hard blockers for `target` (status ===
  // "requires_confirmation") because moving one of their shifts in the same
  // workweek can eliminate overtime or a same-day overlap. A candidate with
  // any other warning would still need confirming after the chain.
  const warnCandidates = candidateRead.candidates.filter(
    (c) =>
      c.employee_id !== target.assigned_employee_id &&
      c.status === "requires_confirmation" &&
      c.warnings.length > 0 &&
      c.warnings.every(
        (w) =>
          w.code === "projected_overtime" ||
          w.code === "multiple_shifts_same_day" ||
          w.code === "employee_assignment_overlap",
      ),
  );
  if (warnCandidates.length === 0) return [];

  const activeStaff = [...roster.employeesById.values()].filter(isActive);

  const chains: DominoChain[] = [];
  const usedPairs = new Set<string>();

  for (const candA of warnCandidates) {
    const empA = roster.employeesById.get(candA.employee_id);
    if (!empA) continue;
    const shiftsA = roster.byPerson.get(candA.employee_id) ?? [];
    const aSameDayConflict = candA.warnings.some(
      (w) =>
        w.code === "multiple_shifts_same_day" ||
        w.code === "employee_assignment_overlap",
    );
    const aOvertime = candA.warnings.some(
      (w) => w.code === "projected_overtime",
    );
    // The candidate read's week already pays shared time once.
    const aWeeklyBefore = Math.max(
      0,
      candA.weekly_paid_minutes - candA.added_paid_minutes,
    );
    const targetForA = heldBy(target, candA.employee_id);

    for (const shiftA of shiftsA) {
      if (shiftA.id === target.id || shiftA.locked) continue;
      if (
        workweekRange(shiftA.schedule_date, policy.workweekStart)?.start !==
        targetWeek
      )
        continue;
      if (aSameDayConflict && shiftA.schedule_date !== target.schedule_date)
        continue;
      const remainingA = shiftsA.filter((s) => s.id !== shiftA.id);
      if (remainingA.some((s) => s.schedule_date === target.schedule_date))
        continue;
      // Recount A's week with `shiftA` gone and `target` added. Time
      // `shiftA` shared with another of A's shifts stays paid.
      const aWeeklyAfter = weekPaidMinutes(
        [...remainingA, targetForA],
        targetWeek,
        policy,
      );
      if (aWeeklyAfter > otLimit) continue;

      // Ensure Employee A has valid rest around `target` once `shiftA` is moved off them.
      const restA = computeCandidateRestContext(
        candA.employee_id,
        remainingA,
        targetRestCalc,
      );
      if (restBelowMinimum(restA, policy.minimumRestMinutes)) continue;

      const shiftARestCalc = prepareRestCalculation(shiftA, policy);
      let bestB: {
        emp: Employee;
        before: number;
        after: number;
      } | null = null;

      for (const empB of activeStaff) {
        if (
          empB.id === candA.employee_id ||
          empB.id === target.assigned_employee_id
        )
          continue;
        if (!employeeMatchesShiftBasics(empB, shiftA)) continue;

        const shiftsB = roster.byPerson.get(empB.id) ?? [];
        if (shiftsB.some((s) => s.schedule_date === shiftA.schedule_date))
          continue;

        const bBefore = weekPaidMinutes(shiftsB, targetWeek, policy);
        const bAfter = weekPaidMinutes(
          [...shiftsB, heldBy(shiftA, empB.id)],
          targetWeek,
          policy,
        );
        if (bAfter > otLimit) continue;
        if (
          empB.maximum_period === "week" &&
          empB.maximum_paid_minutes !== null &&
          bAfter > empB.maximum_paid_minutes
        ) {
          continue;
        }

        const restB = computeCandidateRestContext(
          empB.id,
          shiftsB,
          shiftARestCalc,
        );
        if (restBelowMinimum(restB, policy.minimumRestMinutes)) continue;

        if (!bestB || bBefore < bestB.before) {
          bestB = { emp: empB, before: bBefore, after: bAfter };
        }
      }

      if (bestB) {
        const pairKey = `${candA.employee_id}|${bestB.emp.id}`;
        if (usedPairs.has(pairKey)) continue;
        usedPairs.add(pairKey);
        chains.push({
          id: `${candA.employee_id}:${shiftA.id}:${bestB.emp.id}`,
          empAId: candA.employee_id,
          empAName: candA.display_name,
          aWeeklyBefore,
          aWeeklyAfter,
          shiftA,
          empBId: bestB.emp.id,
          empBName: bestB.emp.display_name,
          bWeeklyBefore: bestB.before,
          bWeeklyAfter: bestB.after,
          reason: !aSameDayConflict
            ? `Avoids overtime for ${candA.display_name}`
            : aOvertime
              ? `Clears same-day conflict and overtime for ${candA.display_name}`
              : `Clears same-day conflict for ${candA.display_name}`,
        });
        if (chains.length >= maxChains) return chains;
      }
    }
  }

  return chains;
}
