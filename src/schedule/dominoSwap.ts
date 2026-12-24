import {
  assignmentsInRange,
  shiftsForRest,
  type AssignmentIndex,
} from "../lib/board";
import type { Employee } from "../lib/employees";
import { localWeekday, moveDate, parseLocalDate } from "../lib/localDate";
import { isActive } from "../lib/records";
import type { Candidates } from "../lib/scheduleEditor";
import type { Assignment } from "../lib/schedules";
import {
  computeCandidateRestContext,
  daysInARowWith,
  paidOnce,
  prepareRestCalculation,
  workweekRange,
  type PeriodRange,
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

function isInWeek(shift: Assignment, week: PeriodRange): boolean {
  return (
    shift.schedule_date >= week.start && shift.schedule_date < week.endExclusive
  );
}

// One person's paid minutes in the workweek. Time two of their shifts share
// is paid once, as in every other hours total.
function weekPaidMinutes(
  shifts: readonly Assignment[],
  week: PeriodRange,
): number {
  const paid = paidOnce(shifts);
  let total = 0;
  for (const s of shifts) if (isInWeek(s, week)) total += paid(s);
  return total;
}

/**
 * Suggests 2-step domino chains without overtime when direct assignment of
 * `target` has no clean eligible candidates (or only overtime-triggering fits):
 *   Step 1: Employee B covers an unlocked shift `shiftA` currently held by Employee A
 *   Step 2: Employee A (now relieved of `shiftA`) takes `target`
 * This is only a pre-filter: `useTwoPersonMoves` has the editor check B, and
 * puts a chain that does not hold up in `refused` for the next person's turn.
 * Applying a chain saves both steps as one change, and the server's analysis
 * decides what blocks or needs confirmation.
 */
export function findDominoChains(
  target: Assignment,
  candidateRead: Candidates | null,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
  /** Civil time, as the database writes it. */
  now: string,
  /** Ids of chains not to suggest. */
  refused: ReadonlySet<string> = new Set(),
  maxChains = 2,
): readonly DominoChain[] {
  if (!candidateRead || target.locked) return [];

  const week = workweekRange(target.schedule_date, policy.workweekStart);
  if (!week) return [];
  const targetRestCalc = prepareRestCalculation(target, policy);
  const otLimit = policy.weeklyOvertimeThresholdMinutes;
  // Nobody can give away a shift they have worked or are working: that would
  // only hide their hours. Once `target` runs, shifts that start with it can
  // still go, and once it is over any shift can, to record what happened.
  const givesFrom =
    target.actual_end_datetime <= now
      ? ""
      : target.actual_start_datetime < now
        ? target.actual_start_datetime
        : now;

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

  // A shift can start or end the day after its schedule date, so one dated
  // just outside the week can still share time with a shift in it.
  const nearFirst = moveDate(week.start, -1);
  const nearLast = moveDate(week.endInclusive, 1);
  const shiftsNearWeek = (employeeId: string) =>
    assignmentsInRange(
      roster.byPerson.get(employeeId) ?? [],
      nearFirst,
      nearLast,
    );

  // Fewest hours first, so the first person who can cover a shift is the best
  // choice, and once one person would go over the limit, so would the rest.
  const activeStaff = [...roster.employeesById.values()]
    .filter(isActive)
    .map((emp) => {
      const near = shiftsNearWeek(emp.id);
      return { emp, near, before: weekPaidMinutes(near, week) };
    })
    .sort((a, b) => a.before - b.before);

  const chains: DominoChain[] = [];
  const usedPairs = new Set<string>();

  for (const candA of warnCandidates) {
    const empA = roster.employeesById.get(candA.employee_id);
    if (!empA) continue;
    const shiftsA = shiftsForRest(roster, candA.employee_id);
    const nearA = shiftsNearWeek(candA.employee_id);
    const aSameDayConflict = candA.warnings.some(
      (w) =>
        w.code === "multiple_shifts_same_day" ||
        w.code === "employee_assignment_overlap",
    );
    // The candidate read's week already pays shared time once.
    const aWeeklyBefore = Math.max(
      0,
      candA.weekly_paid_minutes - candA.added_paid_minutes,
    );
    const targetForA: Assignment = {
      ...target,
      assigned_employee_id: candA.employee_id,
      open_shift: false,
    };

    for (const shiftA of nearA) {
      if (shiftA.id === target.id || shiftA.locked) continue;
      if (shiftA.actual_start_datetime < givesFrom) continue;
      if (!isInWeek(shiftA, week)) continue;
      if (aSameDayConflict && shiftA.schedule_date !== target.schedule_date)
        continue;
      const remainingNearA = nearA.filter((s) => s.id !== shiftA.id);
      if (remainingNearA.some((s) => s.schedule_date === target.schedule_date))
        continue;
      // Recount A's week with `shiftA` gone and `target` added. Time
      // `shiftA` shared with another of A's shifts stays paid.
      const aWeeklyAfter = weekPaidMinutes(
        [...remainingNearA, targetForA],
        week,
      );
      if (aWeeklyAfter > otLimit) continue;

      // Ensure Employee A has valid rest around `target` once `shiftA` is moved off them.
      const keptA = shiftsA.filter((s) => s.id !== shiftA.id);
      const restA = computeCandidateRestContext(
        candA.employee_id,
        keptA,
        targetRestCalc,
      );
      if (restA.overlap || restA.short) continue;
      if (
        shiftA.schedule_date !== target.schedule_date &&
        daysInARowWith(target.schedule_date, keptA) >
          policy.maxConsecutiveWorkdays
      )
        continue;

      const shiftARestCalc = prepareRestCalculation(shiftA, policy);
      const idWith = (cover: Employee) =>
        `${candA.employee_id}:${shiftA.id}:${cover.id}`;
      let bestB: Employee | null = null;

      for (const { emp: empB, near, before } of activeStaff) {
        // Anyone whose shifts overlap `shiftA` fails the rest check below, so
        // it always adds its full paid time here.
        const after = before + shiftA.shift_paid_minutes_snapshot;
        if (after > otLimit) break;
        if (
          empB.id === candA.employee_id ||
          empB.id === target.assigned_employee_id
        )
          continue;
        if (refused.has(idWith(empB))) continue;
        if (
          empB.maximum_period === "week" &&
          empB.maximum_paid_minutes !== null &&
          after > empB.maximum_paid_minutes
        ) {
          continue;
        }
        if (near.some((s) => s.schedule_date === shiftA.schedule_date))
          continue;
        if (!employeeMatchesShiftBasics(empB, shiftA)) continue;

        const shiftsB = shiftsForRest(roster, empB.id);
        const restB = computeCandidateRestContext(
          empB.id,
          shiftsB,
          shiftARestCalc,
        );
        if (restB.overlap || restB.short) continue;
        if (
          daysInARowWith(shiftA.schedule_date, shiftsB) >
          policy.maxConsecutiveWorkdays
        )
          continue;

        bestB = empB;
        break;
      }

      if (bestB) {
        const pairKey = `${candA.employee_id}|${bestB.id}`;
        if (usedPairs.has(pairKey)) continue;
        usedPairs.add(pairKey);
        chains.push({
          id: idWith(bestB),
          empAId: candA.employee_id,
          empAName: candA.display_name,
          aWeeklyBefore,
          aWeeklyAfter,
          shiftA,
          empBId: bestB.id,
          empBName: bestB.display_name,
        });
        if (chains.length >= maxChains) return chains;
      }
    }
  }

  return chains;
}
