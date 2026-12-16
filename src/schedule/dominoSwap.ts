import type { AssignmentIndex } from "../lib/board";
import type { Employee } from "../lib/employees";
import { localWeekday, parseLocalDate } from "../lib/localDate";
import type { Candidates } from "../lib/scheduleEditor";
import type { Assignment } from "../lib/schedules";
import {
  computeCandidateRestContext,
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
  if (emp.archived_at !== null || emp.active_status !== "active") return false;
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

function weekPaidMinutes(
  shifts: readonly Assignment[],
  weekKey: string,
  policy: SchedulingPolicy,
): number {
  let total = 0;
  for (const s of shifts) {
    if (
      workweekRange(s.schedule_date, policy.workweekStart)?.start === weekKey
    ) {
      total += s.shift_paid_minutes_snapshot;
    }
  }
  return total;
}

/**
 * Finds safe, zero-overtime 2-hop Domino Swap chains when direct assignment of
 * `target` has no clean eligible candidates (or only overtime-triggering fits):
 *   Hop 1: Employee B covers an unlocked shift `shiftA` currently held by Employee A
 *   Hop 2: Employee A (now relieved of `shiftA`) cleanly takes `target`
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

  const activeStaff = [...roster.employeesById.values()].filter(
    (e) => e.archived_at === null && e.active_status === "active",
  );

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
    const aWeeklyBefore = Math.max(
      0,
      candA.weekly_paid_minutes - candA.added_paid_minutes,
    );

    const movableShifts = shiftsA.filter((s) => {
      if (s.id === target.id || s.locked) return false;
      if (
        workweekRange(s.schedule_date, policy.workweekStart)?.start !==
        targetWeek
      )
        return false;
      if (aSameDayConflict && s.schedule_date !== target.schedule_date)
        return false;
      const netWeekly =
        candA.weekly_paid_minutes - s.shift_paid_minutes_snapshot;
      if (netWeekly > otLimit) return false;
      return true;
    });

    for (const shiftA of movableShifts) {
      // Ensure Employee A has valid rest around `target` once `shiftA` is moved off them.
      const remainingA = shiftsA.filter((s) => s.id !== shiftA.id);
      if (remainingA.some((s) => s.schedule_date === target.schedule_date))
        continue;
      const restA = computeCandidateRestContext(
        candA.employee_id,
        remainingA,
        targetRestCalc,
      );
      if (
        (restA.restBeforeMinutes !== null &&
          restA.restBeforeMinutes < policy.minimumRestMinutes) ||
        (restA.restAfterMinutes !== null &&
          restA.restAfterMinutes < policy.minimumRestMinutes)
      ) {
        continue;
      }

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
        const bAfter = bBefore + shiftA.shift_paid_minutes_snapshot;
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
        if (
          (restB.restBeforeMinutes !== null &&
            restB.restBeforeMinutes < policy.minimumRestMinutes) ||
          (restB.restAfterMinutes !== null &&
            restB.restAfterMinutes < policy.minimumRestMinutes)
        ) {
          continue;
        }

        if (!bestB || bBefore < bestB.before) {
          bestB = { emp: empB, before: bBefore, after: bAfter };
        }
      }

      if (bestB) {
        const pairKey = `${candA.employee_id}|${bestB.emp.id}`;
        if (usedPairs.has(pairKey)) continue;
        usedPairs.add(pairKey);
        const aWeeklyAfter =
          candA.weekly_paid_minutes - shiftA.shift_paid_minutes_snapshot;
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
