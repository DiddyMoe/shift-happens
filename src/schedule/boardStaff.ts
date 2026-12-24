import { employmentLabels, type Employee } from "../lib/employees";
import { formatHours, hoursText } from "../lib/duration";
import type { StaffWindowMetrics } from "../lib/schedulingPolicy";
import type { Assignment } from "../lib/schedules";
import { isWeekendOperationalDate } from "../lib/schedulingPolicy";

/** The line under or beside a person's name. */
export interface StaffLine {
  readonly text: string;
  /** What needs a look, in bold amber. */
  readonly alert?: string;
}

/** Paid hours against the person's minimum for the days in view. */
export function staffHoursLine(
  employee: Employee | undefined,
  now: StaffWindowMetrics | undefined,
  /** The hours if a proposed move is saved. */
  proposed: StaffWindowMetrics | undefined,
  timeOff: boolean,
): StaffLine {
  if (!now) return { text: "" };
  const paid = now.visiblePaidMinutes;
  if (proposed && proposed.visiblePaidMinutes !== paid) {
    const text = `${hoursText(paid)} → ${formatHours(proposed.visiblePaidMinutes)}`;
    return proposed.overtimeMinutes > now.overtimeMinutes
      ? {
          text,
          alert: `${formatHours(proposed.overtimeMinutes)} overtime`,
        }
      : { text };
  }
  if (employee?.employment_type === "prn" && now.targetMinutes === null)
    return {
      text: `${employmentLabels.prn} · ${formatHours(paid)}`,
      ...(now.overtimeMinutes > 0 && {
        alert: `${formatHours(now.overtimeMinutes)} overtime`,
      }),
    };
  const target = now.targetMinutes;
  const text =
    target === null || target === 0
      ? formatHours(paid)
      : `${hoursText(paid)} of ${formatHours(target)}`;
  if (now.overtimeMinutes > 0)
    return { text, alert: `${formatHours(now.overtimeMinutes)} overtime` };
  if (target !== null && paid < target && now.underMinimum)
    return timeOff
      ? { text: `${text} · time off` }
      : { text, alert: `${formatHours(target - paid)} short` };
  return { text };
}

/** "Full time, nights". */
export function staffKindLine(employee: Employee | undefined): string {
  if (!employee) return "No longer on staff";
  const kind = employmentLabels[employee.employment_type].replace("-", " ");
  return employee.preferred_time_of_day === "night" ? `${kind}, nights` : kind;
}

export function nightsAndWeekends(shifts: readonly Assignment[]) {
  return {
    nights: shifts.filter((a) => a.shift_night_snapshot).length,
    weekends: shifts.filter((a) => isWeekendOperationalDate(a.schedule_date))
      .length,
  };
}
