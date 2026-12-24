import { shortMonths } from "../lib/calendar";
import { dayTitle } from "../lib/handoffWeeks";
import type { Weekday } from "../lib/ipc";
import { localDateOrdinal, moveDate, parseLocalDate } from "../lib/localDate";
import { PERIOD_WEEKS, type PeriodWeeks } from "../lib/periods";
import type { Schedule } from "../lib/schedules";
import { workweekRange } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";

/** Days are counted from 0001-01-01, so positions are plain subtraction. */
export function dayNumber(date: string) {
  const parsed = parseLocalDate(date);
  return parsed.ok ? localDateOrdinal(parsed.value) : NaN;
}
const dateOfDay = (day: number) => moveDate("0001-01-01", day);

/** "Dec 20" */
export function shortDate(date: string) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return "Invalid date";
  return `${shortMonths[parsed.value.month - 1]} ${parsed.value.day}`;
}

export interface Period {
  readonly start: string;
  readonly end: string;
}

/** "Dec 20 – Jan 2" */
export const periodLabel = ({ start, end }: Period) =>
  start === end ? shortDate(start) : `${shortDate(start)} – ${shortDate(end)}`;

/** "Dec 20, 2026 – Jan 2, 2027", or one year when both dates share it. */
export function periodLabelWithYear({ start, end }: Period) {
  const [first, last] = [start.slice(0, 4), end.slice(0, 4)];
  return start === end || first === last
    ? `${periodLabel({ start, end })}, ${last}`
    : `${shortDate(start)}, ${first} – ${shortDate(end)}, ${last}`;
}

type WithDates = Pick<Schedule, "start_date" | "end_date">;

export const periodOf = (schedule: WithDates): Period => ({
  start: schedule.start_date,
  end: schedule.end_date,
});

/** The generator names a schedule after its dates. Say only other names. */
export function ownName(schedule: WithDates & Pick<Schedule, "name">) {
  const { name, start_date, end_date } = schedule;
  return name === `${start_date} to ${end_date}` ||
    name === periodLabel(periodOf(schedule)) ||
    name === periodLabelWithYear(periodOf(schedule))
    ? null
    : name;
}

/** "Winter · Dec 20, 2026 – Jan 2, 2027 · Archived" */
export const planLabel = (
  plan: WithDates & Pick<Schedule, "name" | "archived_at">,
) =>
  [
    ownName(plan),
    periodLabelWithYear(periodOf(plan)),
    plan.archived_at && "Archived",
  ]
    .filter(Boolean)
    .join(" · ");

// ---------- The months on screen ----------

const WINDOW_MONTHS = 7;
/** One month stays on screen when the axis moves. */
export const WINDOW_STEP = WINDOW_MONTHS - 1;

export interface Axis {
  /** First month, as YYYY-MM. */
  readonly from: string;
  readonly start: number;
  /** The day after the last month. */
  readonly end: number;
  readonly months: readonly {
    readonly key: string;
    readonly label: string;
    /** Written beside the first month of a year. */
    readonly year: number | null;
    readonly start: number;
  }[];
  readonly label: string;
}

export function moveMonth(month: string, by: number) {
  const index =
    Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** "Dec", for a month as YYYY-MM or any date in it. */
export const monthName = (month: string) =>
  shortMonths[Number(month.slice(5, 7)) - 1] ?? "";

/** Null when `from` is not a month, or the window leaves the calendar. */
export function axisFrom(from: string): Axis | null {
  if (!/^[0-9]{4}-[0-9]{2}$/.test(from)) return null;
  const keys = Array.from({ length: WINDOW_MONTHS }, (_, i) =>
    moveMonth(from, i),
  );
  const months = keys.map((key) => ({
    key,
    label: monthName(key),
    year: key.endsWith("-01") ? Number(key.slice(0, 4)) : null,
    start: dayNumber(`${key}-01`),
  }));
  const start = dayNumber(`${from}-01`);
  const end = dayNumber(`${moveMonth(from, WINDOW_MONTHS)}-01`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  const last = keys[keys.length - 1]!;
  const years = [Number(from.slice(0, 4)), Number(last.slice(0, 4))];
  return {
    from,
    start,
    end,
    months,
    label:
      years[0] === years[1]
        ? `${monthName(from)} – ${monthName(last)} ${years[1]}`
        : `${monthName(from)} ${years[0]} – ${monthName(last)} ${years[1]}`,
  };
}

/** Percent from the left edge of the axis. */
export const place = (axis: Axis, day: number) =>
  ((day - axis.start) / (axis.end - axis.start)) * 100;

/** Left edge and width in percent, cut to the axis; null when outside it.
 * `until` is the day after the last one. */
export function span(axis: Axis, from: number, until: number) {
  const start = Math.max(from, axis.start);
  const end = Math.min(until, axis.end);
  if (!(end > start)) return null;
  return {
    left: `${place(axis, start)}%`,
    width: `${place(axis, end) - place(axis, start)}%`,
  };
}

/** The first month to show: this month, or an earlier one that still holds
 * the start or publish target of a schedule that hasn't ended. */
export function usualMonth(
  schedules: readonly Schedule[],
  lead: number | null,
  today: string,
) {
  const earliest = `${moveMonth(today.slice(0, 7), -2)}-01`;
  let first = today;
  for (const s of schedules) {
    if (s.archived_at || s.end_date < today) continue;
    const from =
      (lead !== null && !s.published_on && moveDate(s.start_date, -lead)) ||
      s.start_date;
    if (from < first) first = from;
  }
  return (first < earliest ? earliest : first).slice(0, 7);
}

// ---------- Periods with no schedule yet ----------

/** The usual length of the newest schedules, as a length the app offers. */
export function habitWeeks(schedules: readonly Schedule[]): PeriodWeeks {
  const seen = new Set<string>();
  const counts = new Map<PeriodWeeks, number>();
  const newest = [...schedules].sort((a, b) =>
    b.start_date.localeCompare(a.start_date),
  );
  for (const s of newest) {
    // Several drafts for the same dates are one habit, not several.
    const key = s.start_date + s.end_date;
    if (seen.has(key)) continue;
    seen.add(key);
    const weeks = (dayNumber(s.end_date) - dayNumber(s.start_date) + 1) / 7;
    let nearest: PeriodWeeks = 4;
    for (const choice of PERIOD_WEEKS)
      if (Math.abs(choice - weeks) < Math.abs(nearest - weeks))
        nearest = choice;
    counts.set(nearest, (counts.get(nearest) ?? 0) + 1);
    if (seen.size === 5) break;
  }
  // Insertion order is newest first, so the newest length wins a tie.
  let habit: PeriodWeeks = 4;
  let most = 0;
  for (const [weeks, count] of counts)
    if (count > most) {
      habit = weeks;
      most = count;
    }
  return habit;
}

export interface OpenPeriod extends Period {
  /** A schedule comes after it, so its end is fixed. */
  readonly gap: boolean;
}

/** Dates from today on that no active schedule covers, in pieces of `weeks`. */
export function openPeriods(
  schedules: readonly Schedule[],
  today: string,
  weeks: PeriodWeeks,
  weekStart: Weekday,
  until: number,
): OpenPeriod[] {
  const now = dayNumber(today);
  const covered: { start: number; end: number }[] = [];
  for (const s of schedules
    .filter((s) => !s.archived_at)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))) {
    const start = dayNumber(s.start_date);
    const end = dayNumber(s.end_date);
    const last = covered[covered.length - 1];
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else covered.push({ start, end });
  }
  const periods: OpenPeriod[] = [];
  function fill(from: number, to: number) {
    // Keep the weekday the earlier schedules ended on.
    let start = from < now ? from + Math.ceil((now - from) / 7) * 7 : from;
    while (start <= to && start < until) {
      const end = Math.min(start + weeks * 7 - 1, to);
      periods.push({
        start: dateOfDay(start),
        end: dateOfDay(end),
        gap: to !== Infinity,
      });
      start = end + 1;
    }
  }
  if (covered.length === 0) {
    const week = workweekRange(today, weekStart);
    if (week)
      fill(
        dayNumber(week.start === today ? week.start : week.endExclusive),
        Infinity,
      );
  }
  const first = covered[0]?.start ?? now;
  // Whole weeks that end where the first schedule starts.
  fill(first - Math.max(0, Math.floor((first - now) / 7)) * 7, first - 1);
  covered.forEach((part, i) => {
    const next = covered[i + 1];
    fill(part.end + 1, next ? next.start - 1 : Infinity);
  });
  return periods;
}

/** Where a new schedule opens with these dates filled in. */
export const startHref = ({ start, end }: Period) =>
  `/?open=generate&start=${start}&end=${end}`;

// ---------- Words ----------

/** Publication reminders, from the saved setting. */
export type Reminder =
  | { readonly kind: "loading" | "failed" | "off" }
  | { readonly kind: "on"; readonly lead: number };

export const publishTarget = (start: string, reminder: Reminder) =>
  reminder.kind === "on" ? moveDate(start, -reminder.lead) || null : null;

export interface PublishWords {
  readonly tone: "late" | "plain";
  readonly head: string;
  readonly sub: string;
}

/** When something not yet published should reach staff, or how late it is. */
export function publishWords(
  start: string,
  reminder: Reminder,
  today: string,
): PublishWords {
  const target = publishTarget(start, reminder);
  if (target === null) {
    const away = dayNumber(start) - dayNumber(today);
    return {
      tone: "plain",
      head: `${away < 0 ? "Started" : "Starts"} ${dayTitle(start)}`,
      sub:
        reminder.kind === "loading"
          ? "Loading the publish date…"
          : reminder.kind === "failed"
            ? "Publish date not available"
            : away === 0
              ? "Today"
              : away < 0
                ? `${plural(-away, "day")} ago`
                : `${plural(away, "day")} to go`,
    };
  }
  const left = dayNumber(target) - dayNumber(today);
  if (left < 0)
    return {
      tone: "late",
      head: `${plural(-left, "day")} late`,
      sub: `Target was ${shortDate(target)}`,
    };
  return {
    tone: "plain",
    head: left === 0 ? "Publish today" : `Publish by ${dayTitle(target)}`,
    sub: left === 0 ? "Due today" : `${plural(left, "day")} to go`,
  };
}

/** A date without a year is the nearest one, so older dates show theirs. */
const pastDay = (date: string, today: string) =>
  dayNumber(today) - dayNumber(date) > 180
    ? `${dayTitle(date)}, ${date.slice(0, 4)}`
    : dayTitle(date);

export function scheduleWords(
  schedule: Schedule,
  reminder: Reminder,
  today: string,
): PublishWords {
  const { published_on, start_date, end_date } = schedule;
  if (published_on) {
    const notice = dayNumber(start_date) - dayNumber(published_on);
    return {
      tone: "plain",
      head: `Published ${pastDay(published_on, today)}`,
      sub:
        notice === 0
          ? "On the start day"
          : notice > 0
            ? `${plural(notice, "day")} before the start`
            : `${plural(-notice, "day")} after the start`,
    };
  }
  // Nothing is still due once the last day has passed.
  if (end_date < today)
    return {
      tone: "plain",
      head: `Ended ${pastDay(end_date, today)}`,
      sub:
        schedule.status === "draft"
          ? "Still a draft"
          : "No publish date recorded",
    };
  return publishWords(start_date, reminder, today);
}

export interface ShiftCount {
  readonly open: number;
  /** Null when only the open count is known. */
  readonly total: number | null;
}

/** "Draft, 5 open", "Final, not published". */
export function stateWords(schedule: Schedule, count: ShiftCount | undefined) {
  const parts = [
    schedule.status === "draft"
      ? "Draft"
      : schedule.published_on
        ? "Published"
        : "Final, not published",
  ];
  if (count?.total === 0) parts.push("no shifts");
  else if (count && count.open > 0) parts.push(`${count.open} open`);
  else if (count && schedule.status === "draft") parts.push("all filled");
  return parts.join(", ");
}

type Dated = Pick<Schedule, "id" | "start_date" | "end_date">;
const samePeriod = (a: Dated, b: Dated) =>
  a.start_date === b.start_date && a.end_date === b.end_date;

/** Other active drafts for exactly these dates. */
export const sameDateDrafts = (
  schedule: Schedule,
  schedules: readonly Schedule[],
) =>
  schedules.filter(
    (other) =>
      other.id !== schedule.id &&
      !other.archived_at &&
      other.status === "draft" &&
      samePeriod(other, schedule),
  );

/** "Overlaps Jan 3 – Jan 30"; null when the dates belong to one schedule. */
export function overlapWords(schedule: Dated, schedules: readonly Schedule[]) {
  const others = schedules.filter(
    (other) =>
      other.id !== schedule.id &&
      !other.archived_at &&
      other.start_date <= schedule.end_date &&
      other.end_date >= schedule.start_date,
  );
  const same = others.filter((other) => samePeriod(other, schedule)).length;
  const rest = others.filter((other) => !samePeriod(other, schedule));
  const parts: string[] = [];
  if (same > 0) parts.push(`Same dates as ${plural(same, "other")}`);
  if (rest.length === 1)
    parts.push(`Overlaps ${periodLabel(periodOf(rest[0]!))}`);
  else if (rest.length > 1)
    parts.push(`Overlaps ${plural(rest.length, "schedule")}`);
  return parts.join(". ") || null;
}

// ---------- Holidays ----------

/** One star on the axis: a holiday, or a few that fall close together. */
export interface HolidayMark {
  readonly day: number;
  readonly label: string;
}

/** Stars this close together would print on top of each other. */
const STAR_DAYS = 4;

export function holidayMarks(holidays: readonly HolidayMark[]): HolidayMark[] {
  const groups: HolidayMark[][] = [];
  for (const holiday of [...holidays].sort((a, b) => a.day - b.day)) {
    const group = groups[groups.length - 1];
    if (group && holiday.day - group[0]!.day <= STAR_DAYS) group.push(holiday);
    else groups.push([holiday]);
  }
  return groups.map((group) => ({
    day: (group[0]!.day + group[group.length - 1]!.day) / 2,
    label: group.map((holiday) => holiday.label).join(", "),
  }));
}
