import { useEffect, useState } from "react";
import { getSettings, readCommandResult, type Weekday } from "./ipc";
import type { Employee } from "./employees";
import {
  addLocalDays,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "./localDate";
import { parseLocalDateTime } from "./localDateTime";
import type { Assignment } from "./schedules";

export interface SchedulingPolicy {
  readonly quickTurnaroundRuleEnabled: boolean;
  readonly minimumRestMinutes: number;
  readonly workweekStart: Weekday;
  readonly twoWeekAnchorDate: string | null;
  readonly weeklyOvertimeThresholdMinutes: number;
  readonly holidayRotationStartYear: number;
}

export const DEFAULT_POLICY: SchedulingPolicy = {
  quickTurnaroundRuleEnabled: true,
  minimumRestMinutes: 600,
  workweekStart: "sunday",
  twoWeekAnchorDate: null,
  weeklyOvertimeThresholdMinutes: 2400,
  holidayRotationStartYear: 2026,
};

export const WEEKDAY_NUMBERS: Readonly<Record<Weekday, number>> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

export interface PeriodRange {
  readonly start: string;
  readonly endInclusive: string;
  readonly endExclusive: string;
}

/**
 * Loads the manager scheduling policy settings once and stays synchronized
 * whenever `update_manager_setting` succeeds elsewhere in the app.
 */
export function useSchedulingPolicy(): SchedulingPolicy {
  const [policy, setPolicy] = useState<SchedulingPolicy>(DEFAULT_POLICY);

  useEffect(() => {
    let canceled = false;
    async function load() {
      try {
        const settings = readCommandResult(await getSettings());
        if (canceled) return;
        let { quickTurnaroundRuleEnabled, minimumRestMinutes } = DEFAULT_POLICY;
        let workweekStart: Weekday = DEFAULT_POLICY.workweekStart;
        let twoWeekAnchorDate: string | null = DEFAULT_POLICY.twoWeekAnchorDate;
        let weeklyOvertimeThresholdMinutes =
          DEFAULT_POLICY.weeklyOvertimeThresholdMinutes;
        let holidayRotationStartYear = DEFAULT_POLICY.holidayRotationStartYear;
        for (const item of settings) {
          const val = item.value;
          if (!val) continue;
          if (
            item.key === "quick_turnaround_rule_enabled" &&
            val.kind === "boolean"
          )
            quickTurnaroundRuleEnabled = val.value;
          else if (
            item.key === "minimum_rest_minutes_between_shifts" &&
            val.kind === "integer"
          )
            minimumRestMinutes = val.value;
          else if (
            item.key === "workweek_start_weekday" &&
            val.kind === "weekday"
          ) {
            workweekStart = val.value;
          } else if (
            item.key === "two_week_period_anchor_date" &&
            val.kind === "date"
          ) {
            twoWeekAnchorDate = val.value;
          } else if (
            item.key === "weekly_overtime_threshold_minutes" &&
            val.kind === "integer"
          ) {
            weeklyOvertimeThresholdMinutes = val.value;
          } else if (
            item.key === "holiday_rotation_start_year" &&
            val.kind === "integer"
          ) {
            holidayRotationStartYear = val.value;
          }
        }
        setPolicy({
          quickTurnaroundRuleEnabled,
          minimumRestMinutes,
          workweekStart,
          twoWeekAnchorDate,
          weeklyOvertimeThresholdMinutes,
          holidayRotationStartYear,
        });
      } catch {
        // Fall back to canonical defaults; schedule rendering stays functional.
      }
    }
    void load();
    function onOp(event: Event) {
      const detail = (
        event as CustomEvent<{ command?: string; status?: string; id?: string }>
      ).detail;
      if (
        detail?.status === "success" &&
        detail.command === "update_manager_setting" &&
        detail.id !== "theme_preference" &&
        detail.id !== "welcome_completed"
      ) {
        void load();
      }
    }
    window.addEventListener("shifthappens:operation", onOp);
    return () => {
      canceled = true;
      window.removeEventListener("shifthappens:operation", onOp);
    };
  }, []);

  return policy;
}

/**
 * Workweek containing `date`, matching Rust `local_values::workweek_start`
 * (`offset = ((weekday - start) % 7 + 7) % 7`).
 */
export function workweekRange(
  date: string,
  workweekStart: Weekday,
): PeriodRange | null {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return null;
  const startNum = WEEKDAY_NUMBERS[workweekStart];
  const offset = (localWeekday(parsed.value) - startNum + 7) % 7;
  const startRes = addLocalDays(parsed.value, -offset);
  if (!startRes.ok) return null;
  const endIncRes = addLocalDays(startRes.value, 6);
  const endExcRes = addLocalDays(startRes.value, 7);
  if (!endIncRes.ok || !endExcRes.ok) return null;
  return {
    start: formatLocalDate(startRes.value),
    endInclusive: formatLocalDate(endIncRes.value),
    endExclusive: formatLocalDate(endExcRes.value),
  };
}

/**
 * Two-week pay period containing `date`, matching Rust `local_values.rs`:
 * uses Euclidean floor `Math.floor(days / 14) * 14` so dates before the anchor
 * align identically to Rust's `div_euclid(14)`. Falls back to two consecutive
 * `workweekStart` weeks when no anchor date is configured.
 */
export function anchoredTwoWeekRange(
  date: string,
  anchorDate: string | null,
  workweekStart: Weekday,
): PeriodRange | null {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return null;
  if (anchorDate) {
    const anchor = parseLocalDate(anchorDate);
    if (anchor.ok) {
      const diff =
        localDateOrdinal(parsed.value) - localDateOrdinal(anchor.value);
      const startOffset = Math.floor(diff / 14) * 14;
      const startRes = addLocalDays(anchor.value, startOffset);
      if (!startRes.ok) return null;
      const endIncRes = addLocalDays(startRes.value, 13);
      const endExcRes = addLocalDays(startRes.value, 14);
      if (!endIncRes.ok || !endExcRes.ok) return null;
      return {
        start: formatLocalDate(startRes.value),
        endInclusive: formatLocalDate(endIncRes.value),
        endExclusive: formatLocalDate(endExcRes.value),
      };
    }
  }
  const wk = workweekRange(date, workweekStart);
  if (!wk) return null;
  const startParsed = parseLocalDate(wk.start);
  if (!startParsed.ok) return null;
  const endIncRes = addLocalDays(startParsed.value, 13);
  const endExcRes = addLocalDays(startParsed.value, 14);
  if (!endIncRes.ok || !endExcRes.ok) return null;
  return {
    start: wk.start,
    endInclusive: formatLocalDate(endIncRes.value),
    endExclusive: formatLocalDate(endExcRes.value),
  };
}

export function isPeriodComplete(
  period: PeriodRange,
  scheduleStart: string,
  scheduleEnd: string,
): boolean {
  return period.start >= scheduleStart && period.endInclusive <= scheduleEnd;
}

export function isWeekendOperationalDate(date: string): boolean {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return false;
  const wd = localWeekday(parsed.value);
  return wd === 0 || wd === 6;
}

export interface StaffWindowMetrics {
  readonly visiblePaidMinutes: number;
  readonly visibleShiftCount: number;
  readonly targetMinutes: number | null;
  readonly overtimeMinutes: number;
  readonly underMinimum: boolean;
}

// Resolve periods once per operational date, including days with no assignments.
// Complete periods count toward minimums even when someone worked zero shifts.
function periodCalendar(
  dates: readonly string[],
  policy: SchedulingPolicy,
  start: string,
  end: string,
) {
  const weeks = new Map<string, PeriodRange>();
  const twoWeeks = new Map<string, PeriodRange>();
  const byDate = new Map<
    string,
    { week: PeriodRange | null; twoWeek: PeriodRange | null }
  >();
  function lookup(date: string) {
    const cached = byDate.get(date);
    if (cached) return cached;
    const periods = {
      week: workweekRange(date, policy.workweekStart),
      twoWeek: policy.twoWeekAnchorDate
        ? anchoredTwoWeekRange(
            date,
            policy.twoWeekAnchorDate,
            policy.workweekStart,
          )
        : null,
    };
    byDate.set(date, periods);
    return periods;
  }
  for (const date of dates) {
    const { week, twoWeek } = lookup(date);
    if (week) weeks.set(week.start, week);
    if (twoWeek) twoWeeks.set(twoWeek.start, twoWeek);
  }
  const complete = (range: PeriodRange) => isPeriodComplete(range, start, end);
  return {
    lookup,
    weeks,
    completeWeeks: [...weeks.values()].filter(complete),
    completeTwoWeeks: [...twoWeeks.values()].filter(complete),
  };
}

type Totals = Map<string, { minutes: number; shifts: number }>;
function recordShift(totals: Totals, period: PeriodRange, paid: number) {
  const total = totals.get(period.start) ?? { minutes: 0, shifts: 0 };
  total.minutes += paid;
  total.shifts++;
  totals.set(period.start, total);
}

function belowMinimum(
  employee: Employee | undefined,
  calendar: ReturnType<typeof periodCalendar>,
  weekly?: Totals,
  twoWeekly?: Totals,
) {
  if (
    !employee ||
    employee.active_status !== "active" ||
    employee.archived_at !== null ||
    employee.minimum_period === "none"
  )
    return false;
  const weeklyRule = employee.minimum_period === "week";
  const periods = weeklyRule
    ? calendar.completeWeeks
    : calendar.completeTwoWeeks;
  const totals = weeklyRule ? weekly : twoWeekly;
  return periods.some(({ start }) => {
    const total = totals?.get(start);
    return employee.minimum_paid_minutes !== null
      ? (total?.minutes ?? 0) < employee.minimum_paid_minutes
      : (total?.shifts ?? 0) < (employee.minimum_assignment_count ?? 0);
  });
}

export function computeStaffWindowMetrics(
  assignments: readonly Assignment[],
  visibleDates: readonly string[],
  employeesById: ReadonlyMap<string, Employee>,
  policy: SchedulingPolicy,
  scheduleStart: string,
  scheduleEnd: string,
): ReadonlyMap<string, StaffWindowMetrics> {
  const visible = new Set(visibleDates);
  const calendar = periodCalendar(
    visibleDates,
    policy,
    scheduleStart,
    scheduleEnd,
  );
  // An anchored fortnight can touch three workweeks but spans only two.
  const weekCount = Math.max(1, visibleDates.length / 7);
  const totals = new Map<
    string,
    { minutes: number; shifts: number; weekly: Totals; twoWeekly: Totals }
  >();
  for (const a of assignments) {
    const id = a.assigned_employee_id;
    if (a.open_shift || !id) continue;
    const paid = a.shift_paid_minutes_snapshot;
    const staff = totals.get(id) ?? {
      minutes: 0,
      shifts: 0,
      weekly: new Map(),
      twoWeekly: new Map(),
    };
    if (visible.has(a.schedule_date)) {
      staff.minutes += paid;
      staff.shifts++;
    }
    // Include shifts outside the view for overtime and complete-period minimums.
    const { week, twoWeek } = calendar.lookup(a.schedule_date);
    if (week && calendar.weeks.has(week.start))
      recordShift(staff.weekly, week, paid);
    if (twoWeek && employeesById.get(id)?.minimum_period === "two_week")
      recordShift(staff.twoWeekly, twoWeek, paid);
    totals.set(id, staff);
  }

  const result = new Map<string, StaffWindowMetrics>();
  for (const id of new Set([...employeesById.keys(), ...totals.keys()])) {
    const emp = employeesById.get(id);
    const staff = totals.get(id);
    let overtimeMinutes = 0;
    for (const { minutes } of staff?.weekly.values() ?? []) {
      overtimeMinutes += Math.max(
        0,
        minutes - policy.weeklyOvertimeThresholdMinutes,
      );
    }
    const target = emp?.minimum_paid_minutes ?? emp?.maximum_paid_minutes;
    const period =
      emp?.minimum_paid_minutes != null
        ? emp.minimum_period
        : emp?.maximum_period;
    result.set(id, {
      visiblePaidMinutes: staff?.minutes ?? 0,
      visibleShiftCount: staff?.shifts ?? 0,
      targetMinutes:
        target == null
          ? null
          : Math.round((target * weekCount) / (period === "two_week" ? 2 : 1)),
      overtimeMinutes,
      underMinimum: belowMinimum(
        emp,
        calendar,
        staff?.weekly,
        staff?.twoWeekly,
      ),
    });
  }
  return result;
}

export interface FairnessRow {
  readonly employeeId: string;
  readonly displayName: string;
  readonly employmentType: Employee["employment_type"] | null;
  readonly holidayGroup: Employee["holiday_group"] | null;
  readonly paidMinutes: number;
  readonly targetMinutes: number | null;
  readonly overtimeMinutes: number;
  readonly shiftCount: number;
  readonly weekendShifts: number;
  readonly nightShifts: number;
  readonly holidayShifts: number;
  readonly preferenceMatchPct: number | null;
  readonly underMinimum: boolean;
}

export interface FairnessSummary {
  readonly totalSlots: number;
  readonly filledSlots: number;
  readonly coveragePct: number;
  readonly totalOvertimeMinutes: number;
  readonly minWeekends: number;
  readonly maxWeekends: number;
  readonly overallPreferencePct: number | null;
  readonly rows: readonly FairnessRow[];
}

/**
 * Computes schedule-wide workload fairness and equity metrics, including active
 * employees with 0 shifts (matching Rust validation completeness).
 */
export function computeFairnessSummary(
  assignments: readonly Assignment[],
  activeEmployees: readonly Employee[],
  policy: SchedulingPolicy,
  scheduleStart: string,
  scheduleEnd: string,
): FairnessSummary {
  const empById = new Map<string, Employee>();
  for (const e of activeEmployees) empById.set(e.id, e);

  const dates: string[] = [];
  const startParsed = parseLocalDate(scheduleStart);
  const endParsed = parseLocalDate(scheduleEnd);
  if (startParsed.ok && endParsed.ok) {
    const span =
      localDateOrdinal(endParsed.value) - localDateOrdinal(startParsed.value);
    for (let offset = 0; offset <= Math.min(span, 369); offset++) {
      const cur = addLocalDays(startParsed.value, offset);
      if (cur.ok) dates.push(formatLocalDate(cur.value));
    }
  }
  const calendar = periodCalendar(dates, policy, scheduleStart, scheduleEnd);

  let filledSlots = 0;
  let prefTotal = 0;
  let prefMatched = 0;

  interface Acc {
    displayName: string;
    paidMinutes: number;
    shiftCount: number;
    weekendShifts: number;
    nightShifts: number;
    holidayShifts: number;
    prefChecked: number;
    prefHits: number;
    byWeek: Totals;
    byTwoWeek: Totals;
  }
  const accMap = new Map<string, Acc>();
  const ensure = (id: string, name: string): Acc => {
    let acc = accMap.get(id);
    if (!acc) {
      acc = {
        displayName: name,
        paidMinutes: 0,
        shiftCount: 0,
        weekendShifts: 0,
        nightShifts: 0,
        holidayShifts: 0,
        prefChecked: 0,
        prefHits: 0,
        byWeek: new Map(),
        byTwoWeek: new Map(),
      };
      accMap.set(id, acc);
    }
    return acc;
  };

  for (const e of activeEmployees) {
    ensure(e.id, e.display_name);
  }

  for (const a of assignments) {
    if (a.open_shift || !a.assigned_employee_id) continue;
    filledSlots += 1;
    const emp = empById.get(a.assigned_employee_id);
    const name =
      emp?.display_name ??
      a.employee_display_name_snapshot ??
      "Assigned employee";
    const acc = ensure(a.assigned_employee_id, name);
    acc.paidMinutes += a.shift_paid_minutes_snapshot;
    acc.shiftCount += 1;
    if (isWeekendOperationalDate(a.schedule_date)) acc.weekendShifts += 1;
    if (a.shift_night_snapshot) {
      acc.nightShifts += 1;
    }
    if (a.holiday_id) acc.holidayShifts += 1;
    if (emp?.preferred_time_of_day) {
      acc.prefChecked += 1;
      prefTotal += 1;
      if (emp.preferred_time_of_day === a.shift_category_snapshot) {
        acc.prefHits += 1;
        prefMatched += 1;
      }
    }
    const { week, twoWeek } = calendar.lookup(a.schedule_date);
    if (week) recordShift(acc.byWeek, week, a.shift_paid_minutes_snapshot);
    if (twoWeek)
      recordShift(acc.byTwoWeek, twoWeek, a.shift_paid_minutes_snapshot);
  }

  let totalOvertimeMinutes = 0;
  let minWeekends = Number.POSITIVE_INFINITY;
  let maxWeekends = 0;
  const rows: FairnessRow[] = [];

  for (const [empId, acc] of accMap) {
    const emp = empById.get(empId);
    let ot = 0;
    for (const { minutes: paid } of acc.byWeek.values()) {
      if (paid > policy.weeklyOvertimeThresholdMinutes) {
        ot += paid - policy.weeklyOvertimeThresholdMinutes;
      }
    }
    totalOvertimeMinutes += ot;

    const underMinimum = belowMinimum(emp, calendar, acc.byWeek, acc.byTwoWeek);
    const periods =
      emp?.minimum_period === "week"
        ? calendar.completeWeeks
        : calendar.completeTwoWeeks;
    const targetMinutes =
      emp?.minimum_paid_minutes != null && periods.length > 0
        ? emp.minimum_paid_minutes * periods.length
        : null;

    if (emp?.can_work_weekends) {
      minWeekends = Math.min(minWeekends, acc.weekendShifts);
      maxWeekends = Math.max(maxWeekends, acc.weekendShifts);
    }

    rows.push({
      employeeId: empId,
      displayName: acc.displayName,
      employmentType: emp?.employment_type ?? null,
      holidayGroup: emp?.holiday_group ?? null,
      paidMinutes: acc.paidMinutes,
      targetMinutes,
      overtimeMinutes: ot,
      shiftCount: acc.shiftCount,
      weekendShifts: acc.weekendShifts,
      nightShifts: acc.nightShifts,
      holidayShifts: acc.holidayShifts,
      preferenceMatchPct:
        acc.prefChecked > 0
          ? Math.round((acc.prefHits / acc.prefChecked) * 100)
          : null,
      underMinimum,
    });
  }

  rows.sort((a, b) => a.displayName.localeCompare(b.displayName));

  return {
    totalSlots: assignments.length,
    filledSlots,
    coveragePct:
      assignments.length > 0
        ? filledSlots === assignments.length
          ? 100
          : Math.min(99, Math.round((filledSlots / assignments.length) * 100))
        : 100,
    totalOvertimeMinutes,
    minWeekends: Number.isFinite(minWeekends) ? minWeekends : 0,
    maxWeekends,
    overallPreferencePct:
      prefTotal > 0 ? Math.round((prefMatched / prefTotal) * 100) : null,
    rows,
  };
}

/** Local civil minutes, independent of UTC offsets and daylight-saving changes. */
export function wallClockMinutes(value: string) {
  const parsed = parseLocalDateTime(value);
  if (!parsed.ok) return null;
  const { date, time } = parsed.value;
  return localDateOrdinal(date) * 1440 + time.hour * 60 + time.minute;
}

export function computeCandidateRestContext(
  employeeId: string,
  targetShift: Assignment,
  allAssignments: readonly Assignment[],
  weekStart: Weekday = DEFAULT_POLICY.workweekStart,
) {
  const start = wallClockMinutes(targetShift.actual_start_datetime);
  const end = wallClockMinutes(targetShift.actual_end_datetime);
  const week = workweekRange(targetShift.schedule_date, weekStart);
  let workweekNightCount = Number(targetShift.shift_night_snapshot);
  let restBeforeMinutes: number | null = null;
  let recoveryBefore = false;
  let restAfterMinutes: number | null = null;
  for (const a of allAssignments) {
    if (
      a.id === targetShift.id ||
      a.open_shift ||
      a.assigned_employee_id !== employeeId
    )
      continue;
    if (
      a.shift_night_snapshot &&
      week &&
      a.schedule_date >= week.start &&
      a.schedule_date < week.endExclusive
    )
      workweekNightCount++;
    const from = wallClockMinutes(a.actual_start_datetime);
    const to = wallClockMinutes(a.actual_end_datetime);
    if (start === null || end === null || from === null || to === null)
      continue;
    if (from <= start) {
      const gap = start - to;
      if (restBeforeMinutes === null || gap < restBeforeMinutes) {
        restBeforeMinutes = gap;
        recoveryBefore = a.shift_recovery_snapshot;
      } else if (gap === restBeforeMinutes)
        recoveryBefore ||= a.shift_recovery_snapshot;
    } else
      restAfterMinutes = Math.min(restAfterMinutes ?? Infinity, from - end);
  }
  return {
    restBeforeMinutes,
    restAfterMinutes,
    workweekNightCount,
    recoveryBefore,
  };
}
