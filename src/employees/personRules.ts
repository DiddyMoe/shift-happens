/** The rules behind one person's facts: starting values, checks and wording. */
import type {
  EmployeeData,
  EmployeeDeletion,
  EmploymentDefaults,
} from "../lib/employees";
import {
  addLocalDays,
  displayLocalDate,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import type { Schedule } from "../lib/schedules";
import { nameError, notesError, plural } from "../lib/text";

/** 40 h, the starting amount when a paid-hours rule is first chosen. */
export const defaultPaidMinutes = 2400;

export type MinimumRule = "none" | "hours" | "assignments";

type MinimumFields = Pick<
  EmployeeData,
  "minimum_period" | "minimum_paid_minutes" | "minimum_assignment_count"
>;

export const minimumRuleOf = (data: MinimumFields): MinimumRule =>
  data.minimum_period === "none"
    ? "none"
    : data.minimum_assignment_count !== null
      ? "assignments"
      : "hours";

/** The minimum after choosing another kind, keeping what still applies. */
export function withMinimumRule(
  data: MinimumFields,
  rule: MinimumRule,
): MinimumFields {
  return {
    minimum_period:
      rule === "none"
        ? "none"
        : data.minimum_period === "none"
          ? "week"
          : data.minimum_period,
    minimum_paid_minutes:
      rule === "hours"
        ? (data.minimum_paid_minutes ?? defaultPaidMinutes)
        : null,
    minimum_assignment_count:
      rule === "assignments" ? (data.minimum_assignment_count ?? 1) : null,
  };
}

/** What stops this record from being saved, or "" when nothing does. */
export function employeeError(data: EmployeeData): string {
  const text =
    nameError(data.first_name, "First name") ||
    nameError(data.last_name, "Last name") ||
    nameError(data.display_name, "Display name") ||
    notesError(data.notes);
  if (text) return text;
  const { minimum_paid_minutes: least, maximum_paid_minutes: most } = data;
  const rule = minimumRuleOf(data);
  if (rule === "hours" && (least === null || least <= 0))
    return "Enter valid minimum paid hours.";
  if (least !== null && data.minimum_period === "week" && least > 168 * 60)
    return "Minimum paid hours cannot exceed the 168 hours in a week.";
  if (least !== null && data.minimum_period === "two_week" && least > 336 * 60)
    return "Minimum paid hours cannot exceed the 336 hours in two weeks.";
  const count = data.minimum_assignment_count;
  if (
    rule === "assignments" &&
    (count === null || !Number.isInteger(count) || count < 1 || count > 1e6)
  )
    return "Enter a whole number of shifts from 1 to 1,000,000.";
  if (data.maximum_period !== "none" && (most === null || most <= 0))
    return "Enter valid maximum paid hours.";
  if (least !== null && most !== null) {
    if (data.minimum_period === data.maximum_period && least > most)
      return "Minimum paid hours cannot exceed the maximum for the same period.";
    if (
      (data.minimum_period === "week" &&
        data.maximum_period === "two_week" &&
        least * 2 > most) ||
      (data.minimum_period === "two_week" &&
        data.maximum_period === "week" &&
        least > most * 2)
    )
      return "Minimum paid hours can’t be met within the maximum paid hours.";
  }
  if (data.weekend_rotation_pattern === "every_other_weekend") {
    const anchor = parseLocalDate(data.weekend_rotation_anchor_date ?? "");
    const day = anchor.ok ? localWeekday(anchor.value) : null;
    if (day !== 0 && day !== 6) return "Choose a Saturday or Sunday they work.";
  }
  return "";
}

/** The number of days in a schedule, or null when its dates cannot be read. */
function scheduleDayCount(schedule: Pick<Schedule, "start_date" | "end_date">) {
  const start = parseLocalDate(schedule.start_date);
  const end = parseLocalDate(schedule.end_date);
  return start.ok && end.ok
    ? localDateOrdinal(end.value) - localDateOrdinal(start.value) + 1
    : null;
}

/**
 * A minimum scaled to a schedule's dates, so a weekly rule is compared with
 * the whole schedule. Null without a minimum.
 */
export function minimumForSchedule(
  rule: EmploymentDefaults,
  schedule: Pick<Schedule, "start_date" | "end_date">,
): { minutes: number } | { shifts: number } | null {
  if (rule.minimum_period === "none") return null;
  const days = scheduleDayCount(schedule);
  if (days === null || days < 1) return null;
  const periods = days / (rule.minimum_period === "week" ? 7 : 14);
  if (rule.minimum_paid_minutes !== null)
    return { minutes: Math.round(rule.minimum_paid_minutes * periods) };
  if (rule.minimum_assignment_count !== null)
    return { shifts: Math.ceil(rule.minimum_assignment_count * periods) };
  return null;
}

export function newEmployee(defaults: EmploymentDefaults): EmployeeData {
  return {
    first_name: "",
    last_name: "",
    display_name: "",
    employment_type: "full_time",
    active_status: "active",
    holiday_group: "none",
    can_work_day_shift: true,
    can_work_evening_shift: true,
    can_work_night_shift: false,
    can_work_weekdays: true,
    can_work_weekends: true,
    can_work_holidays: true,
    can_work_ortho_or: false,
    preferred_time_of_day: null,
    ...defaults,
    maximum_paid_minutes: null,
    maximum_period: "none",
    weekend_rotation_pattern: "none",
    weekend_rotation_anchor_date: null,
    notes: null,
  };
}

export function deletionSummary(preview: EmployeeDeletion): string {
  const parts = [
    [preview.availability_count, "availability entry", "availability entries"],
    [preview.pto_count, "time off entry", "time off entries"],
    [preview.restriction_count, "restriction", "restrictions"],
    [preview.set_schedule_count, "set schedule", "set schedules"],
  ] as const;
  const owned = parts
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => plural(count, one, many));
  const last = owned.pop();
  const list = owned.length ? `${owned.join(", ")} and ${last}` : last;
  return `${preview.display_name}${list ? ` and their ${list}` : ""} will be permanently deleted. This can’t be undone.`;
}

export function upcomingWeekendSaturdays(
  todayIso: string,
  anchorIso: string | null,
) {
  const baseParsed = parseLocalDate(todayIso);
  if (!baseParsed.ok) return [];
  const dow = localWeekday(baseParsed.value);
  // Saturday of the current/upcoming weekend
  const daysToSat = dow === 6 ? 0 : dow === 0 ? -1 : 6 - dow;
  const firstSat = addLocalDays(baseParsed.value, daysToSat);
  if (!firstSat.ok) return [];
  let anchorSat: string | null = null;
  if (anchorIso) {
    const p = parseLocalDate(anchorIso);
    if (p.ok) {
      const w = localWeekday(p.value);
      if (w === 6) anchorSat = formatLocalDate(p.value);
      else if (w === 0) {
        const prev = addLocalDays(p.value, -1);
        if (prev.ok) anchorSat = formatLocalDate(prev.value);
      }
    }
  }
  const anchorEpoch = anchorSat
    ? Math.floor(Date.parse(`${anchorSat}T00:00:00Z`) / 86_400_000)
    : null;
  const items: { sat: string; label: string; works: boolean | null }[] = [];
  for (let i = 0; i < 8; i++) {
    const d = addLocalDays(firstSat.value, i * 7);
    if (!d.ok) break;
    const sat = formatLocalDate(d.value);
    const satEpoch = Math.floor(Date.parse(`${sat}T00:00:00Z`) / 86_400_000);
    const works =
      anchorEpoch === null
        ? null
        : Math.abs(Math.round((satEpoch - anchorEpoch) / 7)) % 2 === 0;
    items.push({ sat, label: displayLocalDate(sat), works });
  }
  return items;
}

export function anchorGuidance(anchor: string | null) {
  const parsed = anchor ? parseLocalDate(anchor) : null;
  if (!parsed?.ok)
    return "Pick a Saturday or Sunday, or choose a weekend below.";
  const weekday = localWeekday(parsed.value);
  if (weekday === 0) {
    const saturday = addLocalDays(parsed.value, -1);
    return saturday.ok
      ? `Saved as Saturday ${displayLocalDate(formatLocalDate(saturday.value))}, the start of that weekend.`
      : saturday.error.message;
  }
  if (weekday === 6)
    return `Works weekend of ${displayLocalDate(formatLocalDate(parsed.value))}, then every other weekend.`;
  return "This is a weekday. Pick a Saturday or Sunday.";
}
