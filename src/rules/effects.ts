import { weekdayLabels } from "../lib/calendar";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import { inclusiveEnd, moveDate } from "../lib/localDate";
import type { Schedule } from "../lib/schedules";
import {
  ruledRests,
  workRuns,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import type { Finding, ValidationResult } from "../lib/validation";
import { periodLabel, periodOf } from "../year/yearPlan";
import { hoursWords } from "./ruleDrafts";
import type { Person, Roster, WorkedShift } from "./useCurrentRoster";

export interface Rest {
  readonly person: Person;
  readonly prior: WorkedShift;
  readonly next: WorkedShift;
  readonly minutes: number;
}

/** Every rest the rule applies to in the current schedule or at its edges,
 * shortest first. */
export function allRests(
  people: readonly Person[],
  everyShift: boolean,
): Rest[] {
  return people
    .flatMap((person) =>
      ruledRests(person.shifts, everyShift).map((rest) => ({
        person,
        ...rest,
      })),
    )
    .filter(
      ({ prior, next }) => prior.where === "here" || next.where === "here",
    )
    .sort(
      (a, b) =>
        a.minutes - b.minutes ||
        a.next.actual_start_datetime.localeCompare(
          b.next.actual_start_datetime,
        ) ||
        a.person.name.localeCompare(b.person.name),
    );
}

function place(shift: WorkedShift) {
  const day = dayTitle(shift.date);
  if (shift.where === "before") return `the schedule before, on ${day}`;
  if (shift.where === "after") return `the schedule after, on ${day}`;
  return `${shift.position ?? "a shift"} on ${day}`;
}

/** "10 h from OR on Wed Jan 6 to T3 on Thu Jan 7" */
export const restText = ({ prior, next, minutes }: Rest) =>
  `${formatHours(minutes)} from ${place(prior)} to ${place(next)}`;

export interface Run {
  readonly person: Person;
  readonly start: string;
  readonly end: string;
  readonly days: number;
}

/** Each stretch of days in a row that touches the schedule, longest first. */
export function allRuns(
  people: readonly Person[],
  { start_date, end_date }: { start_date: string; end_date: string },
): Run[] {
  return people
    .flatMap((person) =>
      workRuns(person.days).map((run) => ({ person, ...run })),
    )
    .filter((run) => run.end >= start_date && run.start <= end_date)
    .sort(
      (a, b) =>
        b.days - a.days ||
        a.start.localeCompare(b.start) ||
        a.person.name.localeCompare(b.person.name),
    );
}

export const runText = ({ days, start, end }: Run) =>
  days === 1
    ? `1 day, ${dayTitle(start)}`
    : `${plural(days, "day")}, ${dayTitle(start)} – ${dayTitle(end)}`;

/** Someone over or under their hours in one week or pay period. */
export interface PeriodProblem {
  readonly id: string;
  readonly person: string;
  readonly kind: "overtime" | "over" | "under";
  readonly period: "week" | "two_week";
  readonly start: string;
  readonly text: string;
}

export interface PeriodCheck {
  readonly problems: readonly PeriodProblem[];
  /** Someone has two-week hours, but no pay period start is set. */
  readonly startMissing: boolean;
  /** False when the check could not count every person or period. */
  readonly complete: boolean;
}

const problemKind: Partial<Record<Finding["code"], PeriodProblem["kind"]>> = {
  overtime_week_exceeded: "overtime",
  maximum_paid_minutes_exceeded: "over",
  full_time_week_minimum_not_met: "under",
  part_time_two_week_minimum_not_met: "under",
  custom_employee_minimum_not_met: "under",
};
const kindOrder = { overtime: 0, over: 1, under: 2 } as const;

const amount = (value: number, metric: unknown) =>
  metric === "assignment_count" ? plural(value, "shift") : formatHours(value);

function problem(finding: Finding): PeriodProblem | null {
  const kind = problemKind[finding.code];
  const { period, period_start, period_end_exclusive } = finding.context;
  const { metric, total, threshold } = finding.context;
  if (
    !kind ||
    !finding.employee_id ||
    (period !== "week" && period !== "two_week") ||
    typeof period_start !== "string" ||
    typeof period_end_exclusive !== "string" ||
    typeof total !== "number" ||
    typeof threshold !== "number"
  )
    return null;
  const when =
    period === "week"
      ? `the week from ${dayTitle(period_start)}`
      : `${dayTitle(period_start)} – ${dayTitle(inclusiveEnd(period_end_exclusive) ?? period_end_exclusive)}`;
  const limit =
    kind === "overtime"
      ? amount(threshold, metric)
      : kind === "over"
        ? `their own limit of ${amount(threshold, metric)}`
        : `the ${amount(threshold, metric)} they are due`;
  const difference = amount(Math.abs(total - threshold), metric);
  return {
    id: finding.id,
    person: finding.employee_id,
    kind,
    period,
    start: period_start,
    text: `${amount(total, metric)} in ${when}, ${difference} ${kind === "under" ? "under" : "over"} ${limit}`,
  };
}

/** What a check of the schedule says about weeks and pay periods. */
export function periodCheck(result: ValidationResult): PeriodCheck {
  const problems: PeriodProblem[] = [];
  let startMissing = false;
  let missing = false;
  for (const finding of result.findings) {
    startMissing ||= finding.code === "two_week_anchor_missing";
    missing ||=
      finding.code === "hard_rule_data_incomplete" ||
      finding.code === "incomplete_schedule_slots";
    const found = problem(finding);
    if (found) problems.push(found);
  }
  return {
    problems: problems.sort(
      (a, b) =>
        kindOrder[a.kind] - kindOrder[b.kind] || a.start.localeCompare(b.start),
    ),
    startMissing,
    complete: result.complete && !result.truncated && !missing,
  };
}

/** The schedule to publish next: one already made, or the one after them all. */
export function nextToPublish(schedules: readonly Schedule[], today: string) {
  const made = schedules.filter((schedule) => !schedule.archived_at);
  const next = made
    .filter((s) => !s.published_on && s.start_date > today)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))[0];
  if (next)
    return { start: next.start_date, name: periodLabel(periodOf(next)) };
  const last = made.reduce(
    (end, s) => (s.end_date > end ? s.end_date : end),
    "",
  );
  const start = last && moveDate(last, 1);
  return start && start > today
    ? { start, name: `the schedule from ${dayTitle(start)}` }
    : null;
}

// ---------- What to say about it ----------

/** "Femi, Isaac, Ben and 4 more" */
export function nameList(names: readonly string[], most = 5) {
  // Never "and 1 more" where the name itself takes the same room.
  if (names.length <= most + 1)
    return names.length < 2
      ? (names[0] ?? "")
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
  return `${names.slice(0, most).join(", ")} and ${names.length - most} more`;
}

export const peopleCount = (count: number) => plural(count, "person", "people");

export const unique = <T>(values: Iterable<T>) => [...new Set(values)];

type Names = Pick<Roster, "shortName">;

/** "3 people have", with who they are to close the sentence. */
function who(ids: readonly string[], one: string, many: string, by: Names) {
  const found = unique(ids);
  return {
    subject: `${peopleCount(found.length)} ${found.length === 1 ? one : many}`,
    names: nameList(found.map(by.shortName)),
  };
}

export const tooShort = (rests: readonly Rest[], limit: number) =>
  rests.filter(({ minutes }) => minutes < limit);
export const tooLong = (runs: readonly Run[], limit: number) =>
  runs.filter(({ days }) => days > limit);

/** "At 12 hours, 3 people have 5 short rests: Femi, Isaac and Ben." */
export function restLine(rests: readonly Rest[], limit: number, by: Names) {
  const short = tooShort(rests, limit);
  const at = `At ${hoursWords(limit)}`;
  if (!short.length) return `${at}, nobody has a short rest.`;
  const { subject, names } = who(
    short.map(({ person }) => person.id),
    "has",
    "have",
    by,
  );
  return `${at}, ${subject} ${plural(short.length, "short rest")}: ${names}.`;
}

export function runLine(runs: readonly Run[], limit: number, by: Names) {
  const long = tooLong(runs, limit);
  const at = `At ${plural(limit, "day")}`;
  if (!long.length) return `${at}, nobody works longer in a row.`;
  const { subject, names } = who(
    long.map(({ person }) => person.id),
    "works",
    "work",
    by,
  );
  return `${at}, ${subject} longer in a row: ${names}.`;
}

export function weekLine(
  { problems }: PeriodCheck,
  { workweekStart, weeklyOvertimeThresholdMinutes }: SchedulingPolicy,
  by: Names,
) {
  const week = problems.filter(({ period }) => period === "week");
  const overtime = week.filter(({ kind }) => kind === "overtime");
  const own = unique(
    week.filter(({ kind }) => kind !== "overtime").map(({ person }) => person),
  );
  const { subject, names } = who(
    overtime.map(({ person }) => person),
    "goes",
    "go",
    by,
  );
  const over = `over ${hoursWords(weeklyOvertimeThresholdMinutes)}`;
  const line = `With weeks from ${weekdayLabels[workweekStart]}, ${overtime.length ? `${subject} ${over}: ${names}` : `nobody goes ${over}`}.`;
  return own.length
    ? `${line} ${peopleCount(own.length)} ${own.length === 1 ? "is" : "are"} over or under their own weekly hours.`
    : line;
}

export function payPeriodLine(
  { problems, startMissing }: PeriodCheck,
  { twoWeekAnchorDate }: SchedulingPolicy,
  by: Names,
) {
  if (!twoWeekAnchorDate)
    return startMissing
      ? "Two-week hours are not checked until you enter a date."
      : "Nobody in this schedule has two-week hours.";
  const from = `Counted from ${dayTitle(twoWeekAnchorDate)}`;
  const found = problems.filter(({ period }) => period === "two_week");
  if (!found.length)
    return `${from}, nobody is over or under their two-week hours.`;
  const { subject, names } = who(
    found.map(({ person }) => person),
    "is",
    "are",
    by,
  );
  return `${from}, ${subject} over or under their two-week hours: ${names}.`;
}
