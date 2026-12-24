/** One person's record in plain sentences. */
import type { UpcomingEntry } from "../lib/availabilityPto";
import {
  shortMonths,
  shortWeekdays,
  sundayFirst,
  weekdayLabels,
} from "../lib/calendar";
import { formatHours } from "../lib/duration";
import type {
  Employee,
  EmployeeData,
  EmploymentDefaults,
  EmploymentType,
  RestrictionData,
} from "../lib/employees";
import {
  addLocalDays,
  formatLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import type { SetSchedule } from "../lib/setSchedules";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { capitalize, plural } from "../lib/text";
import { restrictionDescription } from "./format";
import { upcomingWeekendSaturdays } from "./personRules";
import { WHOLE_DAY } from "./restrictionWeek";
import type { ScheduleStats } from "./scheduleStats";

const nameList = new Intl.ListFormat("en-US", { type: "conjunction" });
const orList = new Intl.ListFormat("en-US", { type: "disjunction" });

export const typeWords: Record<EmploymentType, string> = {
  full_time: "Full time",
  part_time: "Part time",
  prn: "PRN",
};

export const typeChoices = (["full_time", "part_time", "prn"] as const).map(
  (type) => [type, typeWords[type]] as const,
);

/** "Sat Jan 9" */
export function dayText(date: string) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return date;
  const { month, day } = parsed.value;
  return `${shortWeekdays[localWeekday(parsed.value)]} ${shortMonths[month - 1]} ${day}`;
}

const periodWords = { week: "each week", two_week: "every two weeks" } as const;

const minimumWords = (data: EmploymentDefaults) =>
  data.minimum_period === "none"
    ? null
    : data.minimum_paid_minutes !== null
      ? formatHours(data.minimum_paid_minutes)
      : plural(data.minimum_assignment_count ?? 0, "shift");

/** "Full time, 40 h a week", short enough for the list. */
export function typeAndMinimum(data: Employee): string {
  const type = typeWords[data.employment_type];
  const least = minimumWords(data);
  if (least === null) return type;
  return `${type}, ${least} ${data.minimum_period === "week" ? "a week" : "every two weeks"}`;
}

/** "Full time, at least 40 h and at most 48 h each week" */
export function hoursSentence(data: EmployeeData): string {
  const least = minimumWords(data);
  const most =
    data.maximum_period !== "none" && data.maximum_paid_minutes !== null
      ? formatHours(data.maximum_paid_minutes)
      : null;
  const type = typeWords[data.employment_type];
  const minimumPeriod =
    data.minimum_period === "none" ? "" : periodWords[data.minimum_period];
  const maximumPeriod =
    data.maximum_period === "none" ? "" : periodWords[data.maximum_period];
  if (least === null)
    return most === null
      ? `${type}, no minimum`
      : `${type}, no minimum, at most ${most} ${maximumPeriod}`;
  if (most === null) return `${type}, at least ${least} ${minimumPeriod}`;
  if (minimumPeriod === maximumPeriod)
    return least === most
      ? `${type}, exactly ${least} ${minimumPeriod}`
      : `${type}, at least ${least} and at most ${most} ${minimumPeriod}`;
  return `${type}, at least ${least} ${minimumPeriod} and at most ${most} ${maximumPeriod}`;
}

/** "Evenings and nights, not on weekends. Trained for ORTHO & OR" */
export function worksSentence(data: EmployeeData): string {
  const times = [
    ...(data.can_work_day_shift ? ["days"] : []),
    ...(data.can_work_evening_shift ? ["evenings"] : []),
    ...(data.can_work_night_shift ? ["nights"] : []),
  ];
  const never = [
    ...(data.can_work_weekends ? [] : ["weekends"]),
    ...(data.can_work_holidays ? [] : ["holidays"]),
  ];
  const base = times.length
    ? capitalize(nameList.format(times))
    : "No shifts yet";
  return [
    base + (never.length ? `, not on ${orList.format(never)}` : ""),
    ...(data.can_work_weekdays
      ? []
      : ["Weekdays only when entered as available"]),
    ...(data.can_work_ortho_or ? ["Trained for ORTHO & OR"] : []),
  ].join(". ");
}

const preferenceWords = {
  day: "Days",
  evening: "Evenings",
  night: "Nights",
} as const;
export const prefersSentence = (data: EmployeeData) =>
  data.preferred_time_of_day
    ? preferenceWords[data.preferred_time_of_day]
    : "No preference";

export const holidaySentence = (data: EmployeeData) =>
  data.holiday_group === "none"
    ? "No holiday group"
    : `Group ${data.holiday_group.toUpperCase()}`;

/** "Every other weekend, next Sat Jan 9 and Sun Jan 10" */
export function weekendSentence(data: EmployeeData, today: string): string {
  if (!data.can_work_weekends) return "Does not work weekends";
  if (data.weekend_rotation_pattern === "none") return "Any weekend";
  const next = upcomingWeekendSaturdays(
    today,
    data.weekend_rotation_anchor_date,
  ).find((weekend) => weekend.works);
  if (!next) return "Every other weekend";
  const saturday = parseLocalDate(next.sat);
  const sunday = saturday.ok ? addLocalDays(saturday.value, 1) : null;
  return `Every other weekend, next ${dayText(next.sat)}${sunday?.ok ? ` and ${dayText(formatLocalDate(sunday.value))}` : ""}`;
}

export function availabilitySentence(data: EmployeeData): string {
  if (data.requires_explicit_availability)
    return "Only when entered as available for the whole shift";
  if (data.can_work_weekdays)
    return "Any time, apart from what is entered under Time off";
  return data.can_work_weekends
    ? "Weekends any time, weekdays only when entered as available"
    : "Weekdays only when entered as available";
}

/** "11 shifts, 2 on weekends, 10 nights. Longest run 2 days" */
export function statsSentence(stats: ScheduleStats): string {
  if (stats.shifts === 0) return "No shifts";
  return `${plural(stats.shifts, "shift")}, ${stats.weekends || "none"} on weekends, ${stats.nights ? plural(stats.nights, "night") : "no nights"}. Longest run ${plural(stats.longestRun, "day")}`;
}

interface Blocked {
  readonly id: string;
  /** Where the name is found. Null while the names are loading. */
  readonly list:
    readonly { readonly id: string; readonly name: string }[] | null;
}
const blockedNames = (blocks: readonly Blocked[]) =>
  orList.format(
    blocks.map(
      ({ id, list }) =>
        list?.find((row) => row.id === id)?.name ??
        (list ? "a removed one" : "…"),
    ),
  );

/** One line for each kind of block, e.g. "Not on Mondays or Tuesdays". */
export function blockedSentences(
  rules: readonly RestrictionData[],
  shifts: readonly Blocked[],
  positions: readonly Blocked[],
): string[] {
  const isWholeDay = (rule: RestrictionData) =>
    rule.restriction_kind === "recurring_day_time_block" &&
    rule.start_time === WHOLE_DAY.start &&
    rule.end_time === WHOLE_DAY.end;
  const wholeDays = rules
    .filter(isWholeDay)
    .flatMap((rule) => (rule.weekday ? `${weekdayLabels[rule.weekday]}s` : []));
  return [
    ...rules
      .filter((rule) => !isWholeDay(rule))
      .map((rule) =>
        rule.restriction_kind === "time_of_day_block"
          ? restrictionDescription(rule)
          : `Not ${restrictionDescription(rule)}`,
      ),
    ...(wholeDays.length ? [`Not on ${orList.format(wholeDays)}`] : []),
    ...(shifts.length ? [`Not the shift ${blockedNames(shifts)}`] : []),
    ...(positions.length ? [`Not in ${blockedNames(positions)}`] : []),
  ];
}

/** "Femi Adeyemi, shown as Femi A." */
export function nameSentence(data: EmployeeData): string {
  const full = `${data.first_name} ${data.last_name}`;
  return data.display_name === full
    ? full
    : `${full}, shown as ${data.display_name}`;
}

/** "Mon, Wed and Fri: Day 1. Thu: Evening". Empty without a set schedule. */
export function setScheduleSentences(
  schedule: SetSchedule,
  templates: readonly ShiftTemplate[],
): string[] {
  const names = new Map(templates.map((t) => [t.id, t.name]));
  return Array.from({ length: schedule.repeat_weeks }, (_, week) => {
    const byShift = new Map<string, string[]>();
    sundayFirst.forEach((_day, weekday) => {
      const id = schedule.days[week * 7 + weekday];
      if (!id) return;
      const name = names.get(id) ?? "A removed shift";
      const days = byShift.get(name) ?? [];
      days.push(shortWeekdays[weekday] ?? "");
      byShift.set(name, days);
    });
    if (byShift.size === 0) return "";
    const text = [...byShift]
      .map(([name, days]) => `${nameList.format(days)}: ${name}`)
      .join(". ");
    return schedule.repeat_weeks === 2 ? `Week ${week + 1}: ${text}` : text;
  }).filter(Boolean);
}

/** "Wed Jan 20 – Sat Jan 23, approved" */
export function timeOffSentence(entry: UpcomingEntry): string {
  const dates =
    dayText(entry.start_date) +
    (entry.end_date === entry.start_date
      ? ""
      : ` – ${dayText(entry.end_date)}`);
  const clock =
    entry.start_time && entry.end_time
      ? ` ${entry.start_time}–${entry.end_time}`
      : "";
  return `${dates}${clock}, ${entry.status === null ? availabilityWords[entry.entry_type] : ptoWords[entry.status]}`;
}

const ptoWords = {
  approved: "approved",
  requested: "asked, not answered",
  denied: "denied",
  canceled: "canceled",
} as const;
const availabilityWords = {
  available: "can work",
  unavailable: "cannot work",
  preferred: "prefers to work",
  hard_block: "must not be scheduled",
} as const;
