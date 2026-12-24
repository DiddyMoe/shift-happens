import { MONTH_NAMES, shortMonths, weekdayOffset } from "../lib/calendar";
import { formatHours, hoursText } from "../lib/duration";
import type { GenerationReadiness, TimeOffSummary } from "../lib/generation";
import type { Weekday } from "../lib/ipc";
import {
  calendarMonthRange,
  localDateOrdinal,
  parseLocalDate,
} from "../lib/localDate";
import { PERIOD_WEEKS, type PeriodWeeks } from "../lib/periods";
import type { Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import {
  dayNumber,
  overlapWords,
  periodLabel,
  periodLabelWithYear,
  periodOf,
  type Period,
} from "../year/yearPlan";

export const MOST_DAYS = 370;

/** Zero when either date is not a date or the end comes first. */
function daysIn({ start, end }: Period): number {
  const [first, last] = [parseLocalDate(start), parseLocalDate(end)];
  return first.ok && last.ok
    ? Math.max(
        0,
        localDateOrdinal(last.value) - localDateOrdinal(first.value) + 1,
      )
    : 0;
}

export const validPeriod = (period: Period) => {
  const days = daysIn(period);
  return days >= 1 && days <= MOST_DAYS;
};

/** The length on the switch, or null for any other range. */
export const lengthOf = (period: Period): PeriodWeeks | null =>
  PERIOD_WEEKS.find((weeks) => weeks * 7 === daysIn(period)) ?? null;

/** The shortest board that holds the whole range, or null past six weeks. */
export function boardLength(
  period: Period,
  weekStart: Weekday,
): PeriodWeeks | null {
  const start = parseLocalDate(period.start);
  if (!start.ok) return null;
  const weeks = Math.ceil(
    (weekdayOffset(start.value, weekStart) + daysIn(period)) / 7,
  );
  return PERIOD_WEEKS.find((length) => length >= weeks) ?? null;
}

/** "May 2027" for a whole month, otherwise the dates. */
export function nameFor(period: Period): string {
  const month = period.start.slice(0, 7);
  const range = calendarMonthRange(month);
  return range.ok &&
    range.value.start_date === period.start &&
    range.value.end_date === period.end
    ? `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`
    : periodLabelWithYear(period);
}

/** Why these dates, or what to know about them, in a few words. */
export function startReason(
  period: Period,
  others: readonly Schedule[],
  today: string,
): string {
  const overlap = overlapWords(
    { id: "", start_date: period.start, end_date: period.end },
    others,
  );
  if (overlap) return overlap;
  if (period.end < today) return "These dates have passed";
  if (period.start < today) return "Starts before today";
  const active = others.filter((s) => !s.archived_at);
  const [last] = active
    .filter((s) => s.end_date < period.start)
    .sort((a, b) => b.end_date.localeCompare(a.end_date));
  if (!last) return active.length ? "" : "Your first schedule";
  const gap = dayNumber(period.start) - dayNumber(last.end_date) - 1;
  if (gap > 0)
    return `Leaves ${plural(gap, "day")} open after ${periodLabel(periodOf(last))}`;
  return active.some((s) => s.start_date > period.end)
    ? `Starts the day after ${periodLabel(periodOf(last))}`
    : "Starts the day after your last schedule";
}

// ---------- What goes in ----------

const MOST_NAMES = 5;

/** "Dev, Elena, Femi, Marcus" or "Dev, Elena, Femi, Marcus, Ana and 3 more".
 * The names are the short ones of the whole staff, because someone who is not
 * in this list can share a first name too. */
export function peopleList(
  people: readonly { readonly id: string; readonly display_name: string }[],
  staffNames: ReadonlyMap<string, string>,
): string {
  const names = people.map((p) => staffNames.get(p.id) ?? p.display_name);
  return names.length <= MOST_NAMES + 1
    ? names.join(", ")
    : `${names.slice(0, MOST_NAMES).join(", ")} and ${names.length - MOST_NAMES} more`;
}

/** "47 a week" or "41 to 47 a week". Null when no week lies fully inside. */
export function shiftsAWeek(weeks: GenerationReadiness["weeks"]) {
  const counts = weeks.filter((w) => w.complete).map((w) => w.shift_count);
  if (counts.length === 0) return null;
  const [low, high] = [Math.min(...counts), Math.max(...counts)];
  return low === high ? `${low} a week` : `${low} to ${high} a week`;
}

/** The weekly minimums beside the hours the shifts of a week hold. Without a
 * whole workweek there is nothing to compare: the minimum is cut off anyway. */
export function minimumsAgainstHours(ready: GenerationReadiness) {
  const { paid_minutes, employee_count, shift_minimum_employee_count } =
    ready.weekly_minimums;
  const whole = ready.weeks.filter((w) => w.complete);
  if (employee_count === 0 || paid_minutes === 0 || whole.length === 0)
    return null;
  const held = whole.map((w) => w.paid_minutes);
  const [low, high] = [Math.min(...held), Math.max(...held)];
  const inShifts =
    shift_minimum_employee_count > 0
      ? `. ${plural(shift_minimum_employee_count, "person has", "people have")} a minimum in shifts, not counted here`
      : "";
  const short = low < paid_minutes;
  const holds =
    low === high
      ? `The shifts hold ${formatHours(low)}`
      : `The shifts hold ${hoursText(low)} to ${formatHours(high)}`;
  return {
    short,
    title: `Minimums need ${formatHours(paid_minutes)} a week`,
    detail: `${holds}${short ? ", so expect some short weeks" : ""}${inShifts}`,
  };
}

const monthOf = (date: string) =>
  shortMonths[Number(date.slice(5, 7)) - 1] ?? "";

/** What the waiting requests outside these dates are about. */
export function requestsElsewhere(waiting: TimeOffSummary): string | null {
  const { entry_count, start_date, end_date } = waiting;
  if (entry_count === 0 || !start_date || !end_date) return null;
  const month = Number(start_date.slice(5, 7)) - 1;
  const oneMonth = start_date.slice(0, 7) === end_date.slice(0, 7);
  const [from, to] = [start_date.slice(0, 4), end_date.slice(0, 4)];
  const year = (of: string) => (from === to ? "" : ` ${of}`);
  const when = oneMonth
    ? `for ${MONTH_NAMES[month]}`
    : `between ${monthOf(start_date)}${year(from)} and ${monthOf(end_date)}${year(to)}`;
  return entry_count === 1
    ? `The request waiting is ${when}`
    : `The ${entry_count} requests waiting are all ${when}`;
}
