import { daysBetween, monthDay } from "../inbox/words";
import {
  addLocalDays,
  formatLocalDate,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import type { CurrentSchedule, Schedule } from "../lib/schedules";
import { plural } from "../lib/text";

export interface Day {
  readonly date: string;
  readonly weekday: number;
}

export function daysFrom(start: string, count: number): readonly Day[] {
  const first = parseLocalDate(start);
  const days: Day[] = [];
  if (!first.ok) return days;
  for (let i = 0; i < count; i++) {
    const day = addLocalDays(first.value, i);
    if (!day.ok) break;
    days.push({
      date: formatLocalDate(day.value),
      weekday: localWeekday(day.value),
    });
  }
  return days;
}

/** "Jan 3 – 9" or "Dec 27 – Jan 2" */
export function weekText(from: string, to: string) {
  return from.slice(0, 7) === to.slice(0, 7)
    ? `${monthDay(from)} – ${Number(to.slice(8))}`
    : `${monthDay(from)} – ${monthDay(to)}`;
}

/** The schedule the page opens on, and the grid of weeks that starts there. */
export interface Home {
  readonly schedule: Schedule | null;
  /** The manager chose this schedule, rather than the page picking one. */
  readonly current: boolean;
  /** Week 0 starts here. */
  readonly anchor: string;
  /** The page opens on the weeks with this day: today if the schedule has it. */
  readonly opensOn: string;
  /** Weeks in one page of tiles. */
  readonly block: 4 | 6;
  readonly weeks: PeriodWeeks;
}

/** Without a current schedule, opens on the one running today or the next one
 * after it. Without either, opens on this week. */
export function findHome(
  current: CurrentSchedule | null,
  schedules: readonly Schedule[],
  today: string,
): Home {
  const chosen = current?.kind === "current" ? current.schedule : null;
  const schedule =
    chosen ??
    schedules
      .filter((plan) => plan.end_date >= today)
      .sort(
        (a, b) =>
          a.start_date.localeCompare(b.start_date) ||
          b.updated_at.localeCompare(a.updated_at),
      )[0] ??
    null;
  if (!schedule) {
    const day = parseLocalDate(today);
    const weekday = day.ok ? localWeekday(day.value) : 0;
    return {
      schedule,
      current: false,
      anchor: moveDate(today, -weekday) || today,
      opensOn: today,
      block: 4,
      weeks: 4,
    };
  }
  const { start_date: start, end_date: end } = schedule;
  const length = Math.ceil((daysBetween(start, end) + 1) / 7);
  return {
    schedule,
    current: chosen !== null,
    anchor: start,
    opensOn: start <= today && today <= end ? today : start,
    block: length > 4 ? 6 : 4,
    weeks: length <= 1 ? 1 : length <= 2 ? 2 : length <= 4 ? 4 : 6,
  };
}

/** The weeks on screen, and the row of week tiles they belong to. */
export interface WeekWindow {
  readonly weeks: PeriodWeeks;
  readonly start: string;
  readonly tilesStart: string;
  readonly tiles: 4 | 6;
  /** Weeks to move for the next or previous row of tiles. */
  readonly step: number;
}

/** The weeks that show `date`. They line up with the home schedule, so a
 * two-week view never starts in the middle of its second week. */
export function weekWindow(
  { anchor, block }: Home,
  date: string,
  weeks: PeriodWeeks,
): WeekWindow {
  const week = Math.floor(daysBetween(anchor, date) / 7);
  const from = (size: number) => Math.floor(week / size) * size;
  const at = (index: number) => moveDate(anchor, index * 7) || anchor;
  if (weeks === 6) {
    // A four-week schedule is shown with the two weeks before it.
    const start = at(from(block) - (6 - block));
    return { weeks, start, tilesStart: start, tiles: 6, step: block };
  }
  if (weeks === 4) {
    const start = at(from(4));
    return { weeks, start, tilesStart: start, tiles: 4, step: 4 };
  }
  return {
    weeks,
    start: at(from(weeks)),
    tilesStart: at(from(block)),
    tiles: block,
    step: block,
  };
}

/** The schedule whose shifts a date shows. Copies can share dates, so the
 * current schedule comes first, then final ones, then the latest draft. */
export function scheduleByDate(
  dates: readonly string[],
  schedules: readonly Schedule[],
  current: Schedule | null,
): ReadonlyMap<string, Schedule> {
  const rank = (plan: Schedule) =>
    plan.id === current?.id ? 0 : plan.status === "final" ? 1 : 2;
  const ordered = [...schedules].sort(
    (a, b) => rank(a) - rank(b) || b.updated_at.localeCompare(a.updated_at),
  );
  const owners = new Map<string, Schedule>();
  for (const date of dates) {
    const owner = ordered.find(
      (plan) => plan.start_date <= date && date <= plan.end_date,
    );
    if (owner) owners.set(date, owner);
  }
  return owners;
}

const smallNumbers = ["", "", "two ", "three ", "four ", "five "];
const weeksWord = (count: number) =>
  `${smallNumbers[count] ?? `${count} `}week${count === 1 ? "" : "s"}`;

/** The line under the page title: which dates these are. `owners` is null
 * when the schedules could not be read. */
export function introText(
  { schedule, current }: Home,
  days: readonly Day[],
  owners: ReadonlyMap<string, Schedule> | null,
  today: string,
): string {
  const first = days[0]?.date ?? today;
  const last = days.at(-1)?.date ?? first;
  // Next year's dates far ahead look like this year's without the year.
  const far = Math.abs(daysBetween(today, first)) > 300;
  const dates = weekText(first, last) + (far ? ` ${last.slice(0, 4)}` : "");
  if (schedule) {
    const { start_date: start, end_date: end } = schedule;
    const name = current
      ? "the schedule you are working on"
      : `the schedule “${schedule.name}”`;
    if (first >= start && last <= end) return `${dates}, in ${name}`;
    if (first <= start && last >= end) {
      const before = Math.ceil(daysBetween(first, start) / 7);
      const after = Math.ceil(daysBetween(end, last) / 7);
      const self = current ? "this schedule" : name;
      if (!after)
        return `${dates}, ${self} and the ${weeksWord(before)} before it`;
      if (!before)
        return `${dates}, ${self} and the ${weeksWord(after)} after it`;
      return `${dates}, ${self} and the weeks around it`;
    }
    if (first <= end && last >= start) return `${dates}, partly in ${name}`;
  }
  if (!owners) return dates;
  const shown = new Map(
    days.flatMap(({ date }) => {
      const owner = owners.get(date);
      return owner ? [[owner.id, owner] as const] : [];
    }),
  );
  const only = [...shown.values()][0];
  if (!only) return `${dates}. There is no schedule for these dates yet.`;
  return shown.size === 1
    ? `${dates}, in the schedule “${only.name}”`
    : `${dates}, across ${plural(shown.size, "schedule")}`;
}
