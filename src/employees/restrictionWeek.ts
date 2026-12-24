/** Which parts of a usual week a person's restrictions leave open. */
import { mondayFirst, weekdayLabels } from "../lib/calendar";
import type {
  EmployeeRestriction,
  RestrictionData,
  TimeOfDay,
} from "../lib/employees";
import type { Weekday } from "../lib/ipc";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { restrictionDescription } from "./format";

export const MATRIX_BANDS: readonly {
  id: TimeOfDay;
  name: string;
  label: string;
  start: string;
  end: string;
}[] = [
  {
    id: "day",
    name: "Day",
    label: "Day 0700–1500",
    start: "0700",
    end: "1500",
  },
  {
    id: "evening",
    name: "Evening",
    label: "Evening 1500–2300",
    start: "1500",
    end: "2300",
  },
  {
    id: "night",
    name: "Night",
    label: "Night 2300–0700",
    start: "2300",
    end: "0700",
  },
];
/** Times are HHMM, the only form the backend accepts and stores. */
export const WHOLE_DAY = { start: "0000", end: "2359" } as const;

export const SHORT_DAY: Record<Weekday, string> = {
  monday: "Mon",
  tuesday: "Tue",
  wednesday: "Wed",
  thursday: "Thu",
  friday: "Fri",
  saturday: "Sat",
  sunday: "Sun",
};

export const nameList = new Intl.ListFormat("en-US", { type: "conjunction" });

export type Band = (typeof MATRIX_BANDS)[number];
/** What a restriction blocks, apart from its status and note. */
export type Rule = Omit<RestrictionData, "active_status" | "notes">;

export const bandRule = (band: Band): Rule => ({
  restriction_kind: "time_of_day_block",
  time_of_day: band.id,
  weekday: null,
  start_time: null,
  end_time: null,
});
export const hoursRule = (
  weekday: Weekday,
  hours: { start: string; end: string },
): Rule => ({
  restriction_kind: "recurring_day_time_block",
  time_of_day: null,
  weekday,
  start_time: hours.start,
  end_time: hours.end,
});
export const sameRule = (a: Rule, b: Rule) =>
  a.restriction_kind === b.restriction_kind &&
  a.time_of_day === b.time_of_day &&
  a.weekday === b.weekday &&
  a.start_time === b.start_time &&
  a.end_time === b.end_time;

export const dayNames = (items: readonly RestrictionData[]) =>
  nameList.format(
    items.flatMap((r) => (r.weekday ? weekdayLabels[r.weekday] : [])),
  );

const DAY = 24 * 60;
const WEEK = 7 * DAY;
const clockMinutes = (hhmm: string) =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2));

interface Span {
  from: number;
  to: number;
}
/** Minutes since Monday 0000. An end before the start is on the next day. */
function weekSpan(dayIndex: number, start: string, end: string): Span {
  const from = dayIndex * DAY + clockMinutes(start);
  const to = dayIndex * DAY + clockMinutes(end);
  return { from, to: to < from ? to + DAY : to };
}
/** Sunday night runs into Monday, so the week wraps around. */
const overlaps = (a: Span, b: Span) =>
  [-WEEK, 0, WEEK].some(
    (shift) => a.from + shift < b.to && b.from < a.to + shift,
  );

/**
 * What the active restrictions leave open in one cell. As in scheduling, a
 * weekday block rules out every shift it overlaps, even by a few minutes.
 */
export function matrixCell(
  active: readonly EmployeeRestriction[],
  templates: readonly ShiftTemplate[],
  weekday: Weekday,
  band: Band,
) {
  const find = (rule: Rule) => active.find((r) => sameRule(r, rule));
  const wholeBand = find(bandRule(band));
  const exact = find(hoursRule(weekday, band));
  /** The restriction a click on this cell removes. */
  const own = wholeBand ?? exact ?? find(hoursRule(weekday, WHOLE_DAY));

  const day = mondayFirst.indexOf(weekday);
  const shifts = templates
    .filter((t) => t.time_of_day === band.id)
    .map((t) => {
      // A night shift that starts after midnight belongs to the night before.
      const nextDay = band.id === "night" && t.start_time < "1200";
      return weekSpan(nextDay ? day + 1 : day, t.start_time, t.end_time);
    });
  // With no active shift of this type, the hours in the label stand in.
  if (shifts.length === 0) shifts.push(weekSpan(day, band.start, band.end));

  const blocks = active.flatMap((record) =>
    record.weekday && record.start_time && record.end_time
      ? {
          record,
          span: weekSpan(
            mondayFirst.indexOf(record.weekday),
            record.start_time,
            record.end_time,
          ),
        }
      : [],
  );
  // `own` counts even if it misses every shift, so a click can still remove it.
  const hits = blocks.filter(
    (b) => b.record === own || shifts.some((s) => overlaps(s, b.span)),
  );
  const blockedShifts = shifts.filter((s) =>
    hits.some((b) => overlaps(s, b.span)),
  );
  const state =
    wholeBand || blockedShifts.length === shifts.length
      ? "blocked"
      : hits.length > 0
        ? "partly"
        : "open";
  return {
    state,
    own,
    /** Removing `own` also changes other cells. */
    wide: own !== exact,
    blockedBy: nameList.format(
      hits.map((b) => restrictionDescription(b.record)),
    ),
  } as const;
}
