import { weekdayOffset } from "./calendar";
import { onAppEvent } from "./appEvents";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useEffect, useMemo } from "react";
import { getSettings, type SettingView, type Weekday } from "./ipc";
import type { Employee } from "./employees";
import {
  addLocalDays,
  type LocalDate,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "./localDate";
import { parseLocalDateTime } from "./localDateTime";
import type { Assignment } from "./schedules";

export interface SchedulingPolicy {
  readonly maxConsecutiveWorkdays: number;
  readonly quickTurnaroundRuleEnabled: boolean;
  readonly minimumRestMinutes: number;
  readonly workweekStart: Weekday;
  readonly twoWeekAnchorDate: string | null;
  readonly weeklyOvertimeThresholdMinutes: number;
  readonly holidayRotationStartYear: number;
}

export const DEFAULT_POLICY: SchedulingPolicy = {
  maxConsecutiveWorkdays: 5,
  quickTurnaroundRuleEnabled: true,
  minimumRestMinutes: 600,
  workweekStart: "sunday",
  twoWeekAnchorDate: null,
  weeklyOvertimeThresholdMinutes: 2400,
  holidayRotationStartYear: 2026,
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
  const { data, reload } = useCommandQuery("policy", getSettings);
  useEffect(
    () =>
      onAppEvent("operation", (detail) => {
        if (
          detail?.status === "success" &&
          detail.command === "update_manager_setting" &&
          detail.id !== "publication_lead_days" &&
          detail.id !== "theme_preference" &&
          detail.id !== "welcome_completed"
        ) {
          reload();
        }
      }),
    [reload],
  );
  return useMemo(
    () => (data ? policyFromSettings(data) : DEFAULT_POLICY),
    [data],
  );
}

function policyFromSettings(
  settings: readonly SettingView[],
): SchedulingPolicy {
  const policy = { ...DEFAULT_POLICY };
  for (const { key, value } of settings) {
    if (!value) continue;
    if (key === "quick_turnaround_rule_enabled" && value.kind === "boolean")
      policy.quickTurnaroundRuleEnabled = value.value;
    if (key === "max_consecutive_workdays" && value.kind === "integer")
      policy.maxConsecutiveWorkdays = value.value;
    if (
      key === "minimum_rest_minutes_between_shifts" &&
      value.kind === "integer"
    )
      policy.minimumRestMinutes = value.value;
    if (key === "workweek_start_weekday" && value.kind === "weekday")
      policy.workweekStart = value.value;
    if (key === "two_week_period_anchor_date" && value.kind === "date")
      policy.twoWeekAnchorDate = value.value;
    if (key === "weekly_overtime_threshold_minutes" && value.kind === "integer")
      policy.weeklyOvertimeThresholdMinutes = value.value;
    if (key === "holiday_rotation_start_year" && value.kind === "integer")
      policy.holidayRotationStartYear = value.value;
  }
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
  return weekAlignedRange(parsed.value, workweekStart, 7);
}

function weekAlignedRange(date: LocalDate, start: Weekday, length: 7 | 14) {
  const offset = weekdayOffset(date, start);
  const first = addLocalDays(date, -offset);
  return first.ok ? periodRange(first.value, length) : null;
}

function periodRange(start: LocalDate, length: 7 | 14): PeriodRange | null {
  const last = addLocalDays(start, length - 1);
  const until = addLocalDays(start, length);
  if (!last.ok || !until.ok) return null;
  return {
    start: formatLocalDate(start),
    endInclusive: formatLocalDate(last.value),
    endExclusive: formatLocalDate(until.value),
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
      return startRes.ok ? periodRange(startRes.value, 14) : null;
    }
  }
  return weekAlignedRange(parsed.value, workweekStart, 14);
}

export function isPeriodComplete(
  period: PeriodRange,
  scheduleStart: string,
  scheduleEnd: string,
): boolean {
  return period.start >= scheduleStart && period.endInclusive <= scheduleEnd;
}

const shareFormat = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 1,
});
export function shiftShare(count: number, total: number) {
  return total ? shareFormat.format(count / total) : "—";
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

function weeklyOvertime(totals: Totals | undefined, policy: SchedulingPolicy) {
  let overtime = 0;
  for (const { minutes } of totals?.values() ?? [])
    overtime += Math.max(0, minutes - policy.weeklyOvertimeThresholdMinutes);
  return overtime;
}

// Draft comparison only needs open slots and weekly overtime. Avoid building
// a complete period calendar and sortable fairness rows for both drafts.
export function draftWorkload(
  assignments: readonly Assignment[],
  policy: SchedulingPolicy,
) {
  const weeks = new Map<string, PeriodRange | null>();
  const staff = new Map<string, Totals>();
  let openSlots = 0;
  for (const a of assignments) {
    const id = a.assigned_employee_id;
    if (a.open_shift || !id) {
      openSlots++;
      continue;
    }
    let week = weeks.get(a.schedule_date);
    if (week === undefined) {
      week = workweekRange(a.schedule_date, policy.workweekStart);
      weeks.set(a.schedule_date, week);
    }
    if (!week) continue;
    let totals = staff.get(id);
    if (!totals) {
      totals = new Map();
      staff.set(id, totals);
    }
    recordShift(totals, week, a.shift_paid_minutes_snapshot);
  }
  let totalOvertimeMinutes = 0;
  for (const totals of staff.values())
    totalOvertimeMinutes += weeklyOvertime(totals, policy);
  return { openSlots, totalOvertimeMinutes };
}

function minimumProgress(
  employee: Employee | undefined,
  calendar: ReturnType<typeof periodCalendar>,
  weekTotals?: Totals,
  twoWeekTotals?: Totals,
) {
  if (
    !employee ||
    employee.active_status !== "active" ||
    employee.archived_at !== null ||
    employee.minimum_period === "none"
  )
    return null;
  const weekly = employee.minimum_period === "week";
  const periods = weekly ? calendar.completeWeeks : calendar.completeTwoWeeks;
  const totals = weekly ? weekTotals : twoWeekTotals;
  const required =
    employee.minimum_paid_minutes ?? employee.minimum_assignment_count;
  if (!periods.length || required === null) return null;
  // Extra hours in a different period cannot make up this period's deficit.
  const hours = employee.minimum_paid_minutes !== null;
  let met = 0;
  for (const { start } of periods) {
    const total = totals?.get(start);
    if ((hours ? (total?.minutes ?? 0) : (total?.shifts ?? 0)) >= required)
      met++;
  }
  return {
    met,
    count: periods.length,
    weekly,
    hours,
    required,
    under: met < periods.length,
  };
}

export function computeStaffWindowMetrics(
  assignmentsInPeriod: (first: string, last: string) => readonly Assignment[],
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
  // Compare only like-for-like hours. A partial page or a pay period
  // straddling three workweeks has no whole-window weekly minimum.
  const first = visibleDates[0];
  const last = visibleDates.at(-1);
  function targetPeriods(periods: readonly PeriodRange[], length: number) {
    return first &&
      last &&
      periods.length * length === visible.size &&
      periods[0]?.start === first &&
      periods.at(-1)?.endInclusive === last
      ? periods.length
      : 0;
  }
  const weekCount = targetPeriods(calendar.completeWeeks, 7);
  const twoWeekCount = targetPeriods(calendar.completeTwoWeeks, 14);
  // Off-page shifts only matter in intersecting workweeks or complete
  // two-week minimum periods. Avoid resolving dates across the entire roster.
  let earliest = first ?? "";
  let latest = last ?? "";
  for (const period of [
    ...calendar.weeks.values(),
    ...calendar.completeTwoWeeks,
  ]) {
    if (period.start < earliest) earliest = period.start;
    if (period.endInclusive > latest) latest = period.endInclusive;
  }
  const totals = new Map<
    string,
    { minutes: number; shifts: number; weekly: Totals; twoWeekly: Totals }
  >();
  for (const a of assignmentsInPeriod(earliest, latest)) {
    if (a.schedule_date < earliest || a.schedule_date > latest) continue;
    const id = a.assigned_employee_id;
    if (a.open_shift || !id) continue;
    const paid = a.shift_paid_minutes_snapshot;
    const staff = totals.get(id) ?? {
      minutes: 0,
      shifts: 0,
      weekly: new Map(),
      twoWeekly: new Map(),
    };
    totals.set(id, staff);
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
  }

  const result = new Map<string, StaffWindowMetrics>();
  for (const id of new Set([...employeesById.keys(), ...totals.keys()])) {
    const emp = employeesById.get(id);
    const staff = totals.get(id);
    const overtimeMinutes = weeklyOvertime(staff?.weekly, policy);
    const target = emp?.minimum_paid_minutes;
    const count = emp?.minimum_period === "two_week" ? twoWeekCount : weekCount;
    result.set(id, {
      visiblePaidMinutes: staff?.minutes ?? 0,
      visibleShiftCount: staff?.shifts ?? 0,
      targetMinutes: target == null || !count ? null : target * count,
      overtimeMinutes,
      underMinimum:
        minimumProgress(emp, calendar, staff?.weekly, staff?.twoWeekly)
          ?.under ?? false,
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
  readonly minimum: ReturnType<typeof minimumProgress>;
  readonly overtimeMinutes: number;
  readonly shiftCount: number;
  readonly weekendShifts: number;
  readonly nightShifts: number;
  readonly holidayShifts: number;
  readonly preferenceMatchPct: number | null;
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
  const weekends = new Set(dates.filter(isWeekendOperationalDate));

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
      a.roster_label ??
      a.employee_display_name_snapshot ??
      "Assigned employee";
    const acc = ensure(a.assigned_employee_id, name);
    acc.paidMinutes += a.shift_paid_minutes_snapshot;
    acc.shiftCount += 1;
    if (weekends.has(a.schedule_date)) acc.weekendShifts += 1;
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
    const ot = weeklyOvertime(acc.byWeek, policy);
    totalOvertimeMinutes += ot;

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
      minimum: minimumProgress(emp, calendar, acc.byWeek, acc.byTwoWeek),
      overtimeMinutes: ot,
      shiftCount: acc.shiftCount,
      weekendShifts: acc.weekendShifts,
      nightShifts: acc.nightShifts,
      holidayShifts: acc.holidayShifts,
      preferenceMatchPct:
        acc.prefChecked > 0
          ? Math.round((acc.prefHits / acc.prefChecked) * 100)
          : null,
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
  policy: SchedulingPolicy,
) {
  const week = workweekRange(targetShift.schedule_date, policy.workweekStart);
  let workweekNightCount = Number(targetShift.shift_night_snapshot);
  let latestEnd: string | null = null;
  let recoveryBefore = false;
  let earliestStart: string | null = null;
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
    // Assignment timestamps are verified, fixed-width local datetimes.
    // Find the nearest boundaries before parsing clock values.
    const from = a.actual_start_datetime;
    const to = a.actual_end_datetime;
    if (from <= targetShift.actual_start_datetime) {
      if (latestEnd === null || to > latestEnd) {
        latestEnd = to;
        recoveryBefore = a.shift_recovery_snapshot;
      } else if (to === latestEnd) recoveryBefore ||= a.shift_recovery_snapshot;
    } else if (earliestStart === null || from < earliestStart)
      earliestStart = from;
  }
  function gap(from: string | null, to: string | null) {
    if (!from || !to) return null;
    const start = wallClockMinutes(from);
    const end = wallClockMinutes(to);
    return start === null || end === null ? null : end - start;
  }
  const before = gap(latestEnd, targetShift.actual_start_datetime);
  const after = gap(targetShift.actual_end_datetime, earliestStart);
  const overlap =
    (before !== null && before < 0) || (after !== null && after < 0);
  const short =
    !overlap &&
    ((before !== null &&
      before < policy.minimumRestMinutes &&
      (policy.quickTurnaroundRuleEnabled || recoveryBefore)) ||
      (after !== null &&
        after < policy.minimumRestMinutes &&
        (policy.quickTurnaroundRuleEnabled ||
          targetShift.shift_recovery_snapshot)));
  return {
    restBeforeMinutes: before,
    restAfterMinutes: after,
    workweekNightCount,
    overlap,
    short,
  };
}
