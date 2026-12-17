import { weekdayOffset } from "./calendar";
import type { SettingView, Weekday } from "./ipc";
import type { AssignmentIndex } from "./board";
import { formatHours } from "./duration";
import type { Employee } from "./employees";
import {
  addLocalDays,
  type LocalDate,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "./localDate";
import { wallClockMinutes } from "./localDateTime";
import { isActive } from "./records";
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

const DEFAULT_POLICY: SchedulingPolicy = {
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

export function policyFromSettings(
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

function isPeriodComplete(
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
  readonly maxConsecutiveDays: number;
  readonly maxNightStreak: number;
  readonly quickTurnaroundCount: number;
  readonly shortestQuickTurnaroundMinutes: number | null;
  readonly employmentType: Employee["employment_type"] | null;
}

export interface CircadianStrain {
  readonly maxConsecutiveDays: number;
  readonly maxNightStreak: number;
  readonly quickTurnaroundCount: number;
  readonly shortestQuickTurnaroundMinutes: number | null;
}

type RestShift = Pick<
  Assignment,
  | "actual_start_datetime"
  | "actual_end_datetime"
  | "shift_recovery_snapshot"
  | "assignment_source"
> &
  Partial<Pick<Assignment, "open_shift">>;

/**
 * Rest from the end of `prior` to the start of `next` when a rest rule
 * applies and the rest is shorter than it allows; otherwise null. A shift
 * that overlaps the other owes no rest. One that starts as the other ends
 * has 0 minutes of rest, as in generation and validation.
 */
export function shortRestMinutes(
  prior: RestShift,
  next: RestShift,
  policy: SchedulingPolicy,
): number | null {
  // Assignment timestamps are fixed-width local datetimes.
  if (
    prior.actual_end_datetime > next.actual_start_datetime ||
    (!policy.quickTurnaroundRuleEnabled && !prior.shift_recovery_snapshot)
  )
    return null;
  const end = wallClockMinutes(prior.actual_end_datetime);
  const start = wallClockMinutes(next.actual_start_datetime);
  if (end === null || start === null) return null;
  const gap = start - end;
  return gap < policy.minimumRestMinutes ? gap : null;
}

/**
 * Of a stretch so far and the shift joining it, the one the next rest is
 * measured from: the later end; on equal ends, one a rest rule applies to,
 * then a generated shift, then a recovery shift. Validation's stretches hold
 * only generated shifts, and there it keeps the stretch's shift on equal
 * ends unless only the joining one is a recovery shift. This order picks
 * the same shift: with quick turnarounds off, a rule applies only after
 * recovery shifts.
 */
export function stretchEnd<T extends RestShift>(
  latest: T | undefined,
  next: T,
  policy: SchedulingPolicy,
): T {
  const priority = (shift: T) =>
    (policy.quickTurnaroundRuleEnabled || shift.shift_recovery_snapshot
      ? 4
      : 0) +
    (shift.assignment_source === "generated" ? 2 : 0) +
    (shift.shift_recovery_snapshot ? 1 : 0);
  return !latest ||
    next.actual_end_datetime > latest.actual_end_datetime ||
    (next.actual_end_datetime === latest.actual_end_datetime &&
      priority(next) > priority(latest))
    ? next
    : latest;
}

/**
 * Wall-clock minutes of a shift's end, when its start and end parse and it
 * lasts from 1 minute to under a day; otherwise null. Validation measures no
 * rest across a shift without such an interval.
 */
function restIntervalEnd(shift: RestShift): number | null {
  const start = wallClockMinutes(shift.actual_start_datetime);
  const end = wallClockMinutes(shift.actual_end_datetime);
  if (start === null || end === null) return null;
  return end - start >= 1 && end - start <= 1439 ? end : null;
}

/** Ascending, with a missing value first. */
function compareKnown(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a - b;
}

/**
 * Short rests in one person's shifts, measured as validation does.
 * Overlapping shifts are one stretch, so rest runs from the latest end so
 * far to the next start; a shift that starts as the stretch ends has 0
 * minutes of rest. Manual shifts are exempt from rest
 * rules, so they neither count nor hide a short gap between other shifts.
 * As in validation, a start that does not parse skips the person's rest
 * check, and a shift without a usable interval ends the stretch: rest is
 * never measured across it.
 */
function shortRests<T extends RestShift>(
  shifts: Iterable<T>,
  policy: SchedulingPolicy,
): { prior: T; next: T; minutes: number }[] {
  const keyed = [...shifts]
    .filter((shift) => !shift.open_shift)
    .map((shift) => ({
      shift,
      start: wallClockMinutes(shift.actual_start_datetime),
      end: restIntervalEnd(shift),
    }));
  if (keyed.some(({ start }) => start === null)) return [];
  // Validation's order: start, generated before manual, then end.
  keyed.sort(
    (a, b) =>
      compareKnown(a.start, b.start) ||
      Number(a.shift.assignment_source === "manual") -
        Number(b.shift.assignment_source === "manual") ||
      compareKnown(a.end, b.end),
  );
  const found: { prior: T; next: T; minutes: number }[] = [];
  let latest: T | undefined;
  for (const { shift: next, end } of keyed) {
    if (end === null) {
      latest = undefined;
      continue;
    }
    if (next.assignment_source === "manual") continue;
    const minutes = latest ? shortRestMinutes(latest, next, policy) : null;
    if (latest && minutes !== null)
      found.push({ prior: latest, next, minutes });
    latest = stretchEnd(latest, next, policy);
  }
  return found;
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** One person's staffed shifts by operational-day ordinal: all, and nights. */
function shiftsByDay(shifts: readonly Assignment[]) {
  const all = new Map<number, Assignment[]>();
  const nights = new Map<number, Assignment[]>();
  for (const a of shifts) {
    if (a.open_shift) continue;
    const parsed = parseLocalDate(a.schedule_date);
    if (!parsed.ok) continue;
    const ord = localDateOrdinal(parsed.value);
    append(all, ord, a);
    if (a.shift_night_snapshot) append(nights, ord, a);
  }
  return { all, nights };
}

/** Runs of consecutive day ordinals, earliest first. */
function consecutiveRuns(ordinals: Iterable<number>): number[][] {
  const runs: number[][] = [];
  for (const ord of [...ordinals].sort((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run?.at(-1) === ord - 1) run.push(ord);
    else runs.push([ord]);
  }
  return runs;
}

/**
 * Computes circadian & fatigue strain metrics (consecutive workdays, consecutive
 * night shifts, and quick turnarounds shorter than `policy.minimumRestMinutes`)
 * for one employee's shifts.
 */
export function computeCircadianStrain(
  shifts: readonly Assignment[],
  policy: SchedulingPolicy,
): CircadianStrain {
  const { all, nights } = shiftsByDay(shifts);
  const longestStreak = (days: ReadonlyMap<number, unknown>) =>
    Math.max(0, ...consecutiveRuns(days.keys()).map((run) => run.length));
  const rests = shortRests(shifts, policy);
  return {
    maxConsecutiveDays: longestStreak(all),
    maxNightStreak: longestStreak(nights),
    quickTurnaroundCount: rests.length,
    shortestQuickTurnaroundMinutes: rests.length
      ? Math.min(...rests.map((r) => r.minutes))
      : null,
  };
}

export interface FatigueHighlight {
  readonly kind: "clopening" | "night_streak" | "consecutive_streak";
  readonly label: string;
  readonly detail: string;
}

/**
 * Maps each assignment ID involved in a quick turnaround (< minimumRestMinutes),
 * >=3 consecutive night streak, or >=max(4, maxConsecutiveWorkdays) streak so
 * the board's optional Fatigue Lens illuminates exact offending shifts across
 * 1W, 2W, Focus+Context, and the 4W/6W Code Grid.
 */
export function computeFatigueHighlights(
  byPerson: ReadonlyMap<string, readonly Assignment[]>,
  policy: SchedulingPolicy,
): Map<string, FatigueHighlight> {
  const result = new Map<string, FatigueHighlight>();
  const consecLimit = Math.max(4, policy.maxConsecutiveWorkdays);
  const markRuns = (
    days: ReadonlyMap<number, readonly Assignment[]>,
    minLen: number,
    kind: "night_streak" | "consecutive_streak",
  ) => {
    for (const run of consecutiveRuns(days.keys())) {
      const len = run.length;
      if (len < minLen) continue;
      for (const ord of run) {
        for (const a of days.get(ord) ?? []) {
          if (result.has(a.id)) continue;
          result.set(a.id, {
            kind,
            label: kind === "night_streak" ? `☾ ${len}N` : `${len}d`,
            detail:
              kind === "night_streak"
                ? `${len} consecutive night shifts`
                : `${len} consecutive working days`,
          });
        }
      }
    }
  };

  for (const shifts of byPerson.values()) {
    // 1. Consecutive working days & consecutive nights
    const { all, nights } = shiftsByDay(shifts);
    markRuns(nights, 3, "night_streak");
    markRuns(all, consecLimit, "consecutive_streak");

    // 2. Quick turnarounds (highest priority — overrides streak highlights)
    for (const { prior, next, minutes } of shortRests(shifts, policy)) {
      const rest = formatHours(minutes);
      const flag: FatigueHighlight = {
        kind: "clopening",
        label: `${rest} rest`,
        detail: `Quick turnaround: only ${rest} rest between consecutive shifts`,
      };
      result.set(prior.id, flag);
      result.set(next.id, flag);
    }
  }
  return result;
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

type PaidShift = Pick<
  Assignment,
  | "assigned_employee_id"
  | "actual_start_datetime"
  | "actual_end_datetime"
  | "shift_paid_minutes_snapshot"
> &
  Partial<Pick<Assignment, "open_shift">>;

/**
 * Paid minutes for each shift, paying time two of a person's shifts share
 * once, as in a double shift. The later shift, or the shorter on a tied
 * start, loses the shared minutes; each shift keeps its own unpaid lunch.
 * Matches the desktop's hours rule.
 */
export function paidOnce<T extends PaidShift>(
  assignments: Iterable<T>,
): (a: T) => number {
  type Timed = { a: T; start: number; end: number };
  const byPerson = new Map<string, Timed[]>();
  for (const a of assignments) {
    const id = a.assigned_employee_id;
    const start = wallClockMinutes(a.actual_start_datetime);
    const end = wallClockMinutes(a.actual_end_datetime);
    if (a.open_shift || !id || start === null || end === null) continue;
    append(byPerson, id, { a, start, end });
  }
  const paid = new Map<T, number>();
  for (const list of byPerson.values()) {
    if (list.length < 2) continue;
    list.sort((x, y) => x.start - y.start || y.end - x.end);
    let reach = -Infinity;
    for (const { a, start, end } of list) {
      if (reach > start) {
        const shared = Math.min(reach, end) - start;
        paid.set(a, Math.max(0, a.shift_paid_minutes_snapshot - shared));
      }
      reach = Math.max(reach, end);
    }
  }
  return (a) => paid.get(a) ?? a.shift_paid_minutes_snapshot;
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
  const paid = paidOnce(assignments);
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
    recordShift(totals, week, paid(a));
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
  if (!employee || !isActive(employee) || employee.minimum_period === "none")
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
  let paidMinutes = 0;
  for (const { start } of periods) {
    const total = totals?.get(start);
    paidMinutes += total?.minutes ?? 0;
    if ((hours ? (total?.minutes ?? 0) : (total?.shifts ?? 0)) >= required)
      met++;
  }
  return {
    met,
    paidMinutes,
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
    {
      minutes: number;
      shifts: number;
      weekly: Totals;
      twoWeekly: Totals;
      windowShifts: Assignment[];
    }
  >();
  // A shift from the day before can run into the first day, as in a double.
  const shifts = assignmentsInPeriod(
    moveDate(earliest, -1) || earliest,
    latest,
  );
  const paidMinutes = paidOnce(shifts);
  for (const a of shifts) {
    if (a.schedule_date < earliest || a.schedule_date > latest) continue;
    const id = a.assigned_employee_id;
    if (a.open_shift || !id) continue;
    const paid = paidMinutes(a);
    const staff = totals.get(id) ?? {
      minutes: 0,
      shifts: 0,
      weekly: new Map() as Totals,
      twoWeekly: new Map() as Totals,
      windowShifts: [] as Assignment[],
    };
    totals.set(id, staff);
    staff.windowShifts.push(a);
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
    const strain = computeCircadianStrain(staff?.windowShifts ?? [], policy);
    result.set(id, {
      visiblePaidMinutes: staff?.minutes ?? 0,
      visibleShiftCount: staff?.shifts ?? 0,
      targetMinutes: target == null || !count ? null : target * count,
      overtimeMinutes,
      underMinimum:
        minimumProgress(emp, calendar, staff?.weekly, staff?.twoWeekly)
          ?.under ?? false,
      maxConsecutiveDays: strain.maxConsecutiveDays,
      maxNightStreak: strain.maxNightStreak,
      quickTurnaroundCount: strain.quickTurnaroundCount,
      shortestQuickTurnaroundMinutes: strain.shortestQuickTurnaroundMinutes,
      employmentType: emp?.employment_type ?? null,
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
  readonly targetPaidMinutes: number | null;
  // Paid minutes in the complete periods the target covers.
  readonly targetPeriodPaidMinutes: number | null;
  readonly minimum: ReturnType<typeof minimumProgress>;
  readonly overtimeMinutes: number;
  readonly shiftCount: number;
  readonly weekendEligible: boolean;
  readonly weekendShifts: number;
  readonly nightShifts: number;
  readonly holidayShifts: number;
  readonly preferenceMatchPct: number | null;
  readonly maxConsecutiveDays: number;
  readonly maxNightStreak: number;
  readonly quickTurnarounds: number;
  readonly shortestQuickTurnaroundMinutes: number | null;
}

export interface FairnessSummary {
  readonly totalSlots: number;
  readonly filledSlots: number;
  readonly coveragePct: number;
  readonly totalOvertimeMinutes: number;
  readonly weekendRange: { min: number; max: number } | null;
  readonly overallPreferencePct: number | null;
  readonly rows: readonly FairnessRow[];
}

/**
 * Computes schedule-wide workload fairness and equity metrics, including active
 * employees with 0 shifts (matching Rust validation completeness).
 */
export function computeFairnessSummary(
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
  scheduleStart: string,
  scheduleEnd: string,
): FairnessSummary {
  const totalSlots = roster.rows.length;
  const filledSlots = totalSlots - roster.openRows.length;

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

  let prefTotal = 0;
  let prefMatched = 0;
  let totalOvertimeMinutes = 0;
  let weekendRange: FairnessSummary["weekendRange"] = null;
  const rows: FairnessRow[] = [];

  for (const [employeeId, displayName] of roster.employeeNames) {
    const emp = roster.employeesById.get(employeeId);
    const shifts = roster.byPerson.get(employeeId) ?? [];
    const byWeek: Totals = new Map();
    const byTwoWeek: Totals = new Map();
    const paidOf = paidOnce(shifts);
    let paidMinutes = 0;
    let weekendShifts = 0;
    let nightShifts = 0;
    let holidayShifts = 0;
    let prefHits = 0;
    for (const a of shifts) {
      const paid = paidOf(a);
      paidMinutes += paid;
      if (weekends.has(a.schedule_date)) weekendShifts++;
      if (a.shift_night_snapshot) nightShifts++;
      if (a.holiday_id) holidayShifts++;
      if (emp?.preferred_time_of_day === a.shift_category_snapshot) prefHits++;
      const { week, twoWeek } = calendar.lookup(a.schedule_date);
      if (week) recordShift(byWeek, week, paid);
      if (twoWeek) recordShift(byTwoWeek, twoWeek, paid);
    }

    const overtimeMinutes = weeklyOvertime(byWeek, policy);
    totalOvertimeMinutes += overtimeMinutes;
    const prefChecked = emp?.preferred_time_of_day ? shifts.length : 0;
    prefTotal += prefChecked;
    prefMatched += prefHits;
    const weekendEligible = emp?.can_work_weekends ?? false;
    if (weekendEligible) {
      weekendRange ??= { min: weekendShifts, max: weekendShifts };
      weekendRange.min = Math.min(weekendRange.min, weekendShifts);
      weekendRange.max = Math.max(weekendRange.max, weekendShifts);
    }

    const minimum = minimumProgress(emp, calendar, byWeek, byTwoWeek);
    const targetPaidMinutes =
      minimum && minimum.hours ? minimum.required * minimum.count : null;
    const strain = computeCircadianStrain(shifts, policy);

    rows.push({
      employeeId,
      displayName,
      employmentType: emp?.employment_type ?? null,
      holidayGroup: emp?.holiday_group ?? null,
      paidMinutes,
      targetPaidMinutes,
      targetPeriodPaidMinutes:
        targetPaidMinutes === null ? null : (minimum?.paidMinutes ?? 0),
      minimum,
      overtimeMinutes,
      shiftCount: shifts.length,
      weekendEligible,
      weekendShifts,
      nightShifts,
      holidayShifts,
      preferenceMatchPct:
        prefChecked > 0 ? Math.round((prefHits / prefChecked) * 100) : null,
      maxConsecutiveDays: strain.maxConsecutiveDays,
      maxNightStreak: strain.maxNightStreak,
      quickTurnarounds: strain.quickTurnaroundCount,
      shortestQuickTurnaroundMinutes: strain.shortestQuickTurnaroundMinutes,
    });
  }

  return {
    totalSlots,
    filledSlots,
    coveragePct:
      filledSlots === totalSlots
        ? 100
        : Math.min(99, Math.round((filledSlots / totalSlots) * 100)),
    totalOvertimeMinutes,
    weekendRange,
    overallPreferencePct:
      prefTotal > 0 ? Math.round((prefMatched / prefTotal) * 100) : null,
    rows,
  };
}

// The target's local timestamps and week are shared by the entire candidate list.
export function prepareRestCalculation(
  targetShift: Assignment,
  policy: SchedulingPolicy,
) {
  return {
    targetShift,
    policy,
    week: workweekRange(targetShift.schedule_date, policy.workweekStart),
    start: wallClockMinutes(targetShift.actual_start_datetime),
    end: wallClockMinutes(targetShift.actual_end_datetime),
  };
}

export function computeCandidateRestContext(
  employeeId: string,
  allAssignments: readonly Assignment[],
  {
    targetShift,
    policy,
    week,
    start,
    end,
  }: ReturnType<typeof prepareRestCalculation>,
) {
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
  const prior = latestEnd === null ? null : wallClockMinutes(latestEnd);
  const next = earliestStart === null ? null : wallClockMinutes(earliestStart);
  const before = prior === null || start === null ? null : start - prior;
  const after = next === null || end === null ? null : next - end;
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
