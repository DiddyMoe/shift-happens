import { useEffect, useState } from "react";
import { getSettings, readCommandResult, type Weekday } from "./ipc";
import type { Employee, RulePeriod } from "./employees";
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

/**
 * Computes Y-axis hours, overtime, and target bar metrics for each staff member
 * across the currently visible board window (`visibleDates`), strictly bucketing
 * by `assignment.schedule_date` and summing `shift_paid_minutes_snapshot`.
 */
export function computeStaffWindowMetrics(
  assignments: readonly Assignment[],
  visibleDates: readonly string[],
  employeesById: ReadonlyMap<string, Employee>,
  policy: SchedulingPolicy,
  scheduleStart: string,
  scheduleEnd: string,
): ReadonlyMap<string, StaffWindowMetrics> {
  const visibleSet = new Set(visibleDates);
  const visibleWeekStarts = new Set<string>();
  for (const d of visibleDates) {
    const wk = workweekRange(d, policy.workweekStart);
    if (wk) visibleWeekStarts.add(wk.start);
  }
  const weekCount = Math.max(1, visibleWeekStarts.size);

  // Per-employee paid minutes per workweek (across the full schedule so edge weeks
  // intersecting the visible window compute true weekly overtime!).
  const weeklyPaidByEmp = new Map<string, Map<string, number>>();
  const twoWeekPaidByEmp = new Map<string, Map<string, number>>();
  const visiblePaidByEmp = new Map<string, number>();
  const visibleCountByEmp = new Map<string, number>();

  for (const a of assignments) {
    if (a.open_shift || !a.assigned_employee_id) continue;
    const empId = a.assigned_employee_id;
    const mins = a.shift_paid_minutes_snapshot;
    if (visibleSet.has(a.schedule_date)) {
      visiblePaidByEmp.set(empId, (visiblePaidByEmp.get(empId) ?? 0) + mins);
      visibleCountByEmp.set(empId, (visibleCountByEmp.get(empId) ?? 0) + 1);
    }
    const wk = workweekRange(a.schedule_date, policy.workweekStart);
    if (wk) {
      let byWeek = weeklyPaidByEmp.get(empId);
      if (!byWeek) {
        byWeek = new Map();
        weeklyPaidByEmp.set(empId, byWeek);
      }
      byWeek.set(wk.start, (byWeek.get(wk.start) ?? 0) + mins);
    }
    const tw = anchoredTwoWeekRange(
      a.schedule_date,
      policy.twoWeekAnchorDate,
      policy.workweekStart,
    );
    if (tw) {
      let byTw = twoWeekPaidByEmp.get(empId);
      if (!byTw) {
        byTw = new Map();
        twoWeekPaidByEmp.set(empId, byTw);
      }
      byTw.set(tw.start, (byTw.get(tw.start) ?? 0) + mins);
    }
  }

  const allIds = new Set<string>([
    ...employeesById.keys(),
    ...visiblePaidByEmp.keys(),
    ...weeklyPaidByEmp.keys(),
  ]);
  const result = new Map<string, StaffWindowMetrics>();

  for (const empId of allIds) {
    const emp = employeesById.get(empId);
    const visiblePaidMinutes = visiblePaidByEmp.get(empId) ?? 0;
    const visibleShiftCount = visibleCountByEmp.get(empId) ?? 0;

    // Weekly OT summed over every workweek touching the visible window.
    let overtimeMinutes = 0;
    const empWeeks = weeklyPaidByEmp.get(empId);
    for (const wkStart of visibleWeekStarts) {
      const paid = empWeeks?.get(wkStart) ?? 0;
      if (paid > policy.weeklyOvertimeThresholdMinutes) {
        overtimeMinutes += paid - policy.weeklyOvertimeThresholdMinutes;
      }
    }

    // Target paid minutes scaled cleanly to visible window.
    let targetMinutes: number | null = null;
    if (emp) {
      if (emp.minimum_paid_minutes !== null && emp.minimum_period !== "none") {
        targetMinutes =
          emp.minimum_period === "week"
            ? emp.minimum_paid_minutes * weekCount
            : Math.round((emp.minimum_paid_minutes / 2) * weekCount);
      } else if (
        emp.maximum_paid_minutes !== null &&
        emp.maximum_period !== "none"
      ) {
        targetMinutes =
          emp.maximum_period === "week"
            ? emp.maximum_paid_minutes * weekCount
            : Math.round((emp.maximum_paid_minutes / 2) * weekCount);
      }
    }

    // Minimum check applies ONLY to complete periods intersecting the visible window.
    let underMinimum = false;
    if (
      emp &&
      emp.active_status === "active" &&
      emp.archived_at === null &&
      emp.minimum_paid_minutes !== null &&
      emp.minimum_period !== "none"
    ) {
      const periodKind: RulePeriod = emp.minimum_period;
      if (periodKind === "week") {
        for (const d of visibleDates) {
          const wk = workweekRange(d, policy.workweekStart);
          if (wk && isPeriodComplete(wk, scheduleStart, scheduleEnd)) {
            const paid = empWeeks?.get(wk.start) ?? 0;
            if (paid < emp.minimum_paid_minutes) {
              underMinimum = true;
              break;
            }
          }
        }
      } else if (periodKind === "two_week" && policy.twoWeekAnchorDate) {
        const checked = new Set<string>();
        const empTw = twoWeekPaidByEmp.get(empId);
        for (const d of visibleDates) {
          const tw = anchoredTwoWeekRange(
            d,
            policy.twoWeekAnchorDate,
            policy.workweekStart,
          );
          if (
            tw &&
            !checked.has(tw.start) &&
            isPeriodComplete(tw, scheduleStart, scheduleEnd)
          ) {
            checked.add(tw.start);
            const paid = empTw?.get(tw.start) ?? 0;
            if (paid < emp.minimum_paid_minutes) {
              underMinimum = true;
              break;
            }
          }
        }
      }
    }

    result.set(empId, {
      visiblePaidMinutes,
      visibleShiftCount,
      targetMinutes,
      overtimeMinutes,
      underMinimum,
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

  // Enumerate all complete workweeks & complete two-week periods in the schedule.
  const allWeeks = new Map<string, PeriodRange>();
  const allTwoWeeks = new Map<string, PeriodRange>();
  const startParsed = parseLocalDate(scheduleStart);
  const endParsed = parseLocalDate(scheduleEnd);
  if (startParsed.ok && endParsed.ok) {
    const span =
      localDateOrdinal(endParsed.value) - localDateOrdinal(startParsed.value);
    for (let offset = 0; offset <= Math.min(span, 370); offset += 1) {
      const cur = addLocalDays(startParsed.value, offset);
      if (!cur.ok) break;
      const iso = formatLocalDate(cur.value);
      const wk = workweekRange(iso, policy.workweekStart);
      if (wk) allWeeks.set(wk.start, wk);
      if (policy.twoWeekAnchorDate) {
        const tw = anchoredTwoWeekRange(
          iso,
          policy.twoWeekAnchorDate,
          policy.workweekStart,
        );
        if (tw) allTwoWeeks.set(tw.start, tw);
      }
    }
  }
  const completeWeeks = [...allWeeks.values()].filter((p) =>
    isPeriodComplete(p, scheduleStart, scheduleEnd),
  );
  const completeTwoWeeks = [...allTwoWeeks.values()].filter((p) =>
    isPeriodComplete(p, scheduleStart, scheduleEnd),
  );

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
    byWeek: Map<string, number>;
    byTwoWeek: Map<string, number>;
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
    if (a.shift_night_snapshot || a.shift_category_snapshot === "night") {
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
    const wk = workweekRange(a.schedule_date, policy.workweekStart);
    if (wk) {
      acc.byWeek.set(
        wk.start,
        (acc.byWeek.get(wk.start) ?? 0) + a.shift_paid_minutes_snapshot,
      );
    }
    if (policy.twoWeekAnchorDate) {
      const tw = anchoredTwoWeekRange(
        a.schedule_date,
        policy.twoWeekAnchorDate,
        policy.workweekStart,
      );
      if (tw) {
        acc.byTwoWeek.set(
          tw.start,
          (acc.byTwoWeek.get(tw.start) ?? 0) + a.shift_paid_minutes_snapshot,
        );
      }
    }
  }

  let totalOvertimeMinutes = 0;
  let minWeekends = Number.POSITIVE_INFINITY;
  let maxWeekends = 0;
  const rows: FairnessRow[] = [];

  for (const [empId, acc] of accMap) {
    const emp = empById.get(empId);
    let ot = 0;
    for (const paid of acc.byWeek.values()) {
      if (paid > policy.weeklyOvertimeThresholdMinutes) {
        ot += paid - policy.weeklyOvertimeThresholdMinutes;
      }
    }
    totalOvertimeMinutes += ot;

    let targetMinutes: number | null = null;
    let underMinimum = false;
    if (
      emp &&
      emp.minimum_paid_minutes !== null &&
      emp.minimum_period !== "none"
    ) {
      if (emp.minimum_period === "week") {
        targetMinutes =
          completeWeeks.length > 0
            ? emp.minimum_paid_minutes * completeWeeks.length
            : emp.minimum_paid_minutes * Math.max(1, allWeeks.size);
        for (const p of completeWeeks) {
          if ((acc.byWeek.get(p.start) ?? 0) < emp.minimum_paid_minutes) {
            underMinimum = true;
            break;
          }
        }
      } else if (emp.minimum_period === "two_week") {
        targetMinutes =
          completeTwoWeeks.length > 0
            ? emp.minimum_paid_minutes * completeTwoWeeks.length
            : emp.minimum_paid_minutes;
        for (const p of completeTwoWeeks) {
          if ((acc.byTwoWeek.get(p.start) ?? 0) < emp.minimum_paid_minutes) {
            underMinimum = true;
            break;
          }
        }
      }
    }

    if (!emp || emp.can_work_weekends) {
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
        ? Math.round((filledSlots / assignments.length) * 100)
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
    if (from <= start)
      restBeforeMinutes = Math.min(restBeforeMinutes ?? Infinity, start - to);
    else restAfterMinutes = Math.min(restAfterMinutes ?? Infinity, from - end);
  }
  return { restBeforeMinutes, restAfterMinutes, workweekNightCount };
}
