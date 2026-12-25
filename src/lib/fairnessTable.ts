import { employeeLabel, isOpen, type AssignmentIndex } from "./board";
import type { EmploymentType } from "./employees";
import { hoursText } from "./duration";
import { isActive } from "./records";
import type { Assignment } from "./schedules";
import {
  anchoredTwoWeekRange,
  isWeekendOperationalDate,
  paidOnce,
  workweekRange,
  type SchedulingPolicy,
} from "./schedulingPolicy";
import { shortNames } from "./shortNames";
import { plural } from "./text";
import { timeOfDayOf } from "./timeOfDay";

export interface FairnessDay {
  readonly date: string;
  readonly weekend: boolean;
  /** False when no schedule covers the day, so it is not counted. */
  readonly counted: boolean;
  /** The first day of another schedule. */
  readonly cut: boolean;
}

interface PeriodMinimum {
  readonly weekly: boolean;
  /** False when the minimum is a number of shifts. */
  readonly hours: boolean;
  /** Minutes or shifts for one week or two weeks. */
  readonly required: number;
  /** The share of the minimum that belongs to the counted days. */
  readonly goal: number;
  readonly done: number;
  /** Whole weeks or two-week periods among the counted days. */
  readonly periods: number;
  /** Two-week periods are unknown until Rules says when one starts. */
  readonly noPeriodStart: boolean;
  /** How many of those fall short. Extra hours elsewhere do not make up for it. */
  readonly short: number;
}

export interface FairnessPerson {
  readonly employeeId: string;
  readonly displayName: string;
  readonly employmentType: EmploymentType | null;
  readonly byDate: ReadonlyMap<string, readonly Assignment[]>;
  readonly minutes: number;
  /** True sum of weekly overtime across workweeks in this window (catches 48h/32h splits). */
  readonly overtimeMinutes: number;
  readonly shifts: number;
  readonly minimum: PeriodMinimum | null;
  /** Null when the person cannot work these and has none. */
  readonly weekends: number | null;
  readonly evenings: number | null;
  readonly nights: number | null;
  readonly preferred: { readonly matched: number; readonly of: number } | null;
}

export interface FairnessTable {
  readonly days: readonly FairnessDay[];
  readonly people: readonly FairnessPerson[];
  readonly weekendDays: number;
  /** "1230–1900": the earliest and latest evening start. */
  readonly eveningStarts: string | null;
  readonly nightStaff: number;
}

export type FairnessColumn =
  "name" | "hours" | "weekends" | "evenings" | "nights" | "preferred";

export const preferredPct = ({
  matched,
  of,
}: {
  matched: number;
  of: number;
}) => Math.round((matched / of) * 100);

/** Below the minimum over all the days shown. */
export const isUnderMinimum = (m: PeriodMinimum | null) =>
  m !== null && m.short > 0 && m.done < m.goal;

/** Reaches the total, but not in every week or two-week period. */
export const isShortInPart = (m: PeriodMinimum | null) =>
  m !== null && m.short > 0 && m.done >= m.goal;

/**
 * Counts each person's shifts on the given dates, and nothing outside them.
 * Days before and after the schedule count when a neighboring schedule's
 * shifts are given for them.
 */
export function fairnessTable(
  roster: Pick<
    AssignmentIndex,
    "rows" | "byPerson" | "employeesById" | "employeeNames"
  >,
  neighborShifts: readonly Assignment[],
  policy: SchedulingPolicy,
  dates: readonly string[],
  scheduleStart: string,
  scheduleEnd: string,
): FairnessTable {
  const planOf = new Map<string, string>();
  for (const a of roster.rows) planOf.set(a.schedule_date, a.schedule_id);
  const names = new Map(roster.employeeNames);
  const nearby = new Map<string, Assignment[]>();
  const wanted = new Set(dates);
  for (const a of neighborShifts) {
    if (!wanted.has(a.schedule_date)) continue;
    planOf.set(a.schedule_date, a.schedule_id);
    const id = a.assigned_employee_id;
    if (isOpen(a) || !id) continue;
    if (!names.has(id)) names.set(id, employeeLabel(a));
    const list = nearby.get(id);
    if (list) list.push(a);
    else nearby.set(id, [a]);
  }
  let plan: string | undefined;
  const days = dates.map((date): FairnessDay => {
    const next = planOf.get(date);
    const cut = next !== undefined && plan !== undefined && next !== plan;
    plan = next ?? plan;
    return {
      date,
      weekend: isWeekendOperationalDate(date),
      counted:
        next !== undefined || (date >= scheduleStart && date <= scheduleEnd),
      cut,
    };
  });
  const counted = new Set(days.filter((d) => d.counted).map((d) => d.date));
  const weekends = new Set(
    days.filter((d) => d.counted && d.weekend).map((d) => d.date),
  );

  // A minimum is judged only over weeks and two-week periods shown in full.
  const wholePeriods = (length: 7 | 14) => {
    const found = new Map<string, string[]>();
    for (const date of counted) {
      const range =
        length === 7
          ? workweekRange(date, policy.workweekStart)
          : policy.twoWeekAnchorDate
            ? anchoredTwoWeekRange(
                date,
                policy.twoWeekAnchorDate,
                policy.workweekStart,
              )
            : null;
      if (!range) continue;
      const group = found.get(range.start);
      if (group) group.push(date);
      else found.set(range.start, [date]);
    }
    return [...found.values()].filter((group) => group.length === length);
  };
  const weeks = wholePeriods(7);
  const twoWeeks = wholePeriods(14);

  const eveningStarts = new Set<string>();
  let nightStaff = 0;
  const people: FairnessPerson[] = [];
  for (const [employeeId, displayName] of names) {
    const employee = roster.employeesById.get(employeeId);
    const own = roster.byPerson.get(employeeId) ?? [];
    const near = nearby.get(employeeId);
    const all = near ? [...own, ...near] : own;
    const byDate = new Map<string, Assignment[]>();
    const minutesOn = new Map<string, number>();
    const minutesByWeek = new Map<string, number>();
    const paidOf = paidOnce(all);
    let minutes = 0;
    let shifts = 0;
    let weekendCount = 0;
    let evenings = 0;
    let nights = 0;
    let matched = 0;
    for (const a of all) {
      const date = a.schedule_date;
      if (!counted.has(date)) continue;
      const list = byDate.get(date);
      if (list) list.push(a);
      else byDate.set(date, [a]);
      const paid = paidOf(a);
      minutes += paid;
      minutesOn.set(date, (minutesOn.get(date) ?? 0) + paid);
      const wk = workweekRange(date, policy.workweekStart)?.start;
      if (wk) minutesByWeek.set(wk, (minutesByWeek.get(wk) ?? 0) + paid);
      shifts++;
      if (weekends.has(date)) weekendCount++;
      // Only the shift's night switch counts, as in Fairness history. A Night
      // time of day alone sets just its group and color.
      if (a.shift_night_snapshot) nights++;
      if (timeOfDayOf(a) === "evening") {
        evenings++;
        eveningStarts.add(a.shift_start_snapshot);
      }
      if (employee?.preferred_time_of_day === a.shift_category_snapshot)
        matched++;
    }
    if (employee?.can_work_night_shift) nightStaff++;

    let minimum: PeriodMinimum | null = null;
    const required =
      employee?.minimum_paid_minutes ?? employee?.minimum_assignment_count;
    if (
      employee &&
      isActive(employee) &&
      employee.minimum_period !== "none" &&
      required &&
      counted.size > 0
    ) {
      const weekly = employee.minimum_period === "week";
      const hours = employee.minimum_paid_minutes !== null;
      const periods = weekly ? weeks : twoWeeks;
      const amount = (group: readonly string[]) =>
        group.reduce(
          (sum, date) =>
            sum +
            (hours
              ? (minutesOn.get(date) ?? 0)
              : (byDate.get(date)?.length ?? 0)),
          0,
        );
      minimum = {
        weekly,
        hours,
        required,
        goal: (required * counted.size) / (weekly ? 7 : 14),
        done: hours ? minutes : shifts,
        periods: periods.length,
        noPeriodStart: !weekly && !policy.twoWeekAnchorDate,
        short: periods.filter((group) => amount(group) < required).length,
      };
    }
    let overtimeMinutes = 0;
    for (const weekMins of minutesByWeek.values()) {
      if (weekMins > policy.weeklyOvertimeThresholdMinutes) {
        overtimeMinutes += weekMins - policy.weeklyOvertimeThresholdMinutes;
      }
    }
    const count = (n: number, can: boolean | undefined) =>
      n === 0 && can === false ? null : n;
    people.push({
      employeeId,
      displayName,
      employmentType: employee?.employment_type ?? null,
      byDate,
      minutes,
      overtimeMinutes,
      shifts,
      minimum,
      weekends: count(weekendCount, employee?.can_work_weekends),
      evenings: count(evenings, employee?.can_work_evening_shift),
      nights: count(nights, employee?.can_work_night_shift),
      preferred:
        employee?.preferred_time_of_day && shifts
          ? { matched, of: shifts }
          : null,
    });
  }
  const starts = [...eveningStarts].sort();
  const first = starts[0];
  const last = starts.at(-1);
  return {
    days,
    people,
    weekendDays: weekends.size,
    eveningStarts:
      !first || !last ? null : [...new Set([first, last])].join("–"),
    nightStaff,
  };
}

function sortValue(p: FairnessPerson, column: FairnessColumn): number | null {
  switch (column) {
    case "name":
      return 0;
    case "hours":
      return p.minimum && p.minimum.goal > 0
        ? p.minimum.done / p.minimum.goal
        : null;
    case "preferred":
      return p.preferred && p.preferred.matched / p.preferred.of;
    default:
      return p[column];
  }
}

/** People without a value for the column stay at the end either way. */
export function sortFairness(
  people: readonly FairnessPerson[],
  column: FairnessColumn,
  ascending: boolean,
): FairnessPerson[] {
  const byName = (a: FairnessPerson, b: FairnessPerson) =>
    a.displayName.localeCompare(b.displayName);
  return [...people].sort((a, b) => {
    if (column === "name") return ascending ? byName(a, b) : byName(b, a);
    const x = sortValue(a, column);
    const y = sortValue(b, column);
    if (x === null || y === null)
      return Number(x === null) - Number(y === null) || byName(a, b);
    return (ascending ? x - y : y - x) || byName(a, b);
  });
}

const countNames = {
  weekends: ["weekend shift", "weekend shifts", "work weekends"],
  evenings: ["evening", "evenings", "work evenings"],
  nights: ["night", "nights", "work nights"],
} as const;

function onePerson(
  person: FairnessPerson,
  name: string,
  column: FairnessColumn,
): string {
  switch (column) {
    case "name":
      return `${name} has ${plural(person.shifts, "shift")} on these dates.`;
    case "hours":
      return `${name}: ${minimumTitle(person)}`;
    case "preferred":
      return person.preferred
        ? `${name} gets the preferred time of day in ${preferredPct(person.preferred)}% of shifts.`
        : `${name} has no shifts to compare with a preferred time of day.`;
    default: {
      const [one, many, verb] = countNames[column];
      const value = person[column];
      return value === null
        ? `${name} does not ${verb}.`
        : `${name} works ${value ? plural(value, one, many) : `no ${many}`} on these dates.`;
    }
  }
}

const listNames = new Intl.ListFormat("en", { type: "conjunction" });

/** One plain sentence or two on what the chosen column shows. */
export function fairnessHeading(
  people: readonly FairnessPerson[],
  column: FairnessColumn,
  everyone: readonly FairnessPerson[],
): string {
  if (!people.length) return "Nobody matches.";
  const short = shortNames(
    everyone.map((p) => ({ id: p.employeeId, display_name: p.displayName })),
  );
  const nameOf = (p: FairnessPerson) =>
    short.get(p.employeeId) ?? p.displayName;
  const names = (list: readonly FairnessPerson[]) =>
    listNames.format(list.map(nameOf).sort((a, b) => a.localeCompare(b)));
  const [only] = people;
  if (only && people.length === 1) return onePerson(only, nameOf(only), column);
  // Say so when a filter leaves people out: the most of four is not the most.
  const group =
    people.length < everyone.length ? `Of these ${people.length}, ` : "";
  const nobody = group ? "nobody" : "Nobody";

  if (column === "name")
    return `${plural(people.length, "person", "people")}, in order of name.`;

  if (column === "hours") {
    const judged = people.filter((p) => p.minimum && p.minimum.periods > 0);
    const waiting = people.filter((p) => p.minimum && !p.minimum.periods);
    const twoWeek = waiting.filter((p) => !p.minimum?.weekly);
    if (!judged.length)
      return !waiting.length
        ? `${group}${nobody} has a minimum.`
        : waiting.every((p) => p.minimum?.noPeriodStart)
          ? "Two-week minimums are not checked until Rules has the start of a pay period."
          : "These dates are shorter than the period each minimum covers.";
    const under = judged.filter((p) => isUnderMinimum(p.minimum)).length;
    const part = judged.filter((p) => isShortInPart(p.minimum)).length;
    const text = under
      ? `${under} of ${plural(judged.length, "person", "people")} ${under === 1 ? "is" : "are"} under their minimum.`
      : part
        ? `${part} of ${plural(judged.length, "person", "people")} ${part === 1 ? "is" : "are"} short in part of these weeks.`
        : `${group}${group ? "everyone" : "Everyone"} with a minimum reaches it.`;
    const rest =
      under && part
        ? ` ${part} more ${part === 1 ? "is" : "are"} short in part of these weeks.`
        : !twoWeek.length
          ? ""
          : twoWeek.length > 3
            ? ` ${twoWeek.length} people have a two-week minimum.`
            : ` ${names(twoWeek)} ${twoWeek.length === 1 ? "has" : "have"} a two-week minimum.`;
    return text + rest;
  }

  if (column === "preferred") {
    const list = people.flatMap((p) =>
      p.preferred
        ? [{ p, pct: preferredPct(p.preferred), ...p.preferred }]
        : [],
    );
    if (!list.length)
      return `${group}${nobody} has shifts to compare with a preferred time of day.`;
    if (list.every((x) => x.matched === x.of))
      return `${group}${group ? "everyone" : "Everyone"} works at the time of day they prefer.`;
    const lowest = Math.min(...list.map((x) => x.pct));
    const last = list.filter((x) => x.pct === lowest).map((x) => x.p);
    return `${group}${last.length > 3 ? `${last.length} people` : names(last)} ${last.length === 1 ? "gets" : "get"} the preferred time of day least often, ${lowest}% of shifts.`;
  }

  const [one, many, verb] = countNames[column];
  const able = people.filter((p) => p[column] !== null);
  const unable = people.filter((p) => p[column] === null);
  if (!able.length) return `${group}${nobody} can ${verb}.`;
  const most = Math.max(...able.map((p) => p[column] ?? 0));
  const top = able.filter((p) => p[column] === most);
  const head =
    most === 0
      ? `${nobody} has a ${one} on these dates.`
      : able.length === 1
        ? `${names(top)} works ${plural(most, one, many)}.`
        : top.length === 1
          ? `${names(top)} works the most ${many}, ${most}.`
          : top.length <= 3
            ? `${names(top)} each work the most ${many}, ${most}.`
            : `${nobody} works more than ${plural(most, one, many)}.`;
  const tail = !unable.length
    ? ""
    : unable.length > 2
      ? ` ${plural(able.length, "person", "people")} can work them.`
      : ` ${names(unable)} ${unable.length === 1 ? "does" : "do"} not ${verb}.`;
  return group + head + tail;
}

/** The hover text behind an hours bar. */
export function minimumTitle(p: FairnessPerson): string {
  const m = p.minimum;
  if (!m) return `${hoursText(p.minutes)} h. No minimum.`;
  const amount = (n: number) =>
    m.hours ? `${hoursText(n)} h` : plural(Math.round(n * 100) / 100, "shift");
  const period = m.weekly ? "a week" : "two weeks";
  const share =
    m.goal === m.required
      ? ""
      : ` That is ${amount(m.goal)} for the days counted here.`;
  const result = m.noPeriodStart
    ? " Rules has no start of a pay period yet, so it is not checked."
    : !m.periods
      ? ` These dates do not include ${m.weekly ? "a whole week" : "a whole two-week period"}, so it is not checked.`
      : m.short
        ? ` Short in ${m.short} of ${plural(m.periods, m.weekly ? "week" : "two-week period")}.`
        : "";
  return `${amount(m.done)}. The minimum is ${amount(m.required)} in ${period}.${share}${result}`;
}
