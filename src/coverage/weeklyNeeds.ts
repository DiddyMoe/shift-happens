import { shortWeekdays, sundayFirst, weekdayLabels } from "../lib/calendar";
import type { Employee, TimeOfDay } from "../lib/employees";
import type { Weekday } from "../lib/ipc";
import {
  coverageItemData,
  type CoverageItem,
  type CoverageItemData,
  type CoverageTemplate,
  type Position,
} from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import type { ShiftTemplate } from "../lib/shiftTemplates";

const DAY = 1440;
/** The most people one shift can ask for on one day. */
export const MAX_NEEDED = 100;
/** Digits typed this close together, in milliseconds, make one number. */
export const TYPING_GAP_MS = 1500;

/** Some people on one shift. Offsets count days after the day of the cell. */
export interface NeedLine {
  readonly shiftId: string;
  readonly start: number;
  readonly end: number;
  readonly count: number;
}

/** One position on one day of the normal week. */
export interface Cell {
  readonly day: Weekday;
  readonly positionId: string;
}

export const cellKey = ({ day, positionId }: Cell) => `${day}|${positionId}`;
export function cellOf(key: string): Cell {
  const split = key.indexOf("|");
  return {
    day: key.slice(0, split) as Weekday,
    positionId: key.slice(split + 1),
  };
}

/** What one weekday's default plan asks for, as last read. */
export interface DayPlan {
  readonly template: CoverageTemplate;
  readonly items: readonly CoverageItem[];
  /** Why the shifts couldn't be read, or "". */
  readonly error: string;
}
export type WeekPlans = Readonly<Record<Weekday, DayPlan | null>>;

/** A changed cell, with what was saved when the change began. */
export interface CellEdit {
  readonly lines: readonly NeedLine[];
  readonly base: string;
}
export type Edits = ReadonlyMap<string, CellEdit>;

export type ShiftsById = ReadonlyMap<string, ShiftTemplate>;

export const lineKey = (line: Omit<NeedLine, "count">) =>
  `${line.shiftId}|${line.start}|${line.end}`;

const itemLine = (item: CoverageItem): NeedLine => ({
  shiftId: item.shift_template_id,
  start: item.actual_start_day_offset,
  end: item.actual_end_day_offset,
  count: item.required_count,
});

/** Saved lines by cell. A cell with nothing in it has no entry. */
export function savedLines(week: WeekPlans) {
  const cells = new Map<string, NeedLine[]>();
  for (const day of sundayFirst)
    for (const item of week[day]?.items ?? []) {
      const key = cellKey({ day, positionId: item.shift_position_id });
      const lines = cells.get(key);
      if (lines) lines.push(itemLine(item));
      else cells.set(key, [itemLine(item)]);
    }
  return cells;
}

/** The same text for the same shifts and numbers, in any order. */
export const fingerprint = (lines: readonly NeedLine[]) =>
  lines
    .map((line) => `${lineKey(line)}|${line.count}`)
    .sort()
    .join(";");

export const cellTotal = (lines: readonly NeedLine[]) =>
  lines.reduce((sum, line) => sum + line.count, 0);

/** The line most people are on. */
export const mainLine = (lines: readonly NeedLine[]) =>
  lines.reduce<NeedLine | null>(
    (main, line) => (main && main.count >= line.count ? main : line),
    null,
  );

/**
 * The same cell with another total. The main shift takes the difference; the
 * other shifts give people up only once it has none left.
 */
export function withTotal(
  lines: readonly NeedLine[],
  total: number,
  usual: NeedLine | null,
): readonly NeedLine[] | null {
  const main = mainLine(lines);
  if (!main) {
    if (total === 0) return [];
    return usual ? [{ ...usual, count: total }] : null;
  }
  let excess = cellTotal(lines) - total;
  const next = lines.map((line) => {
    if (line !== main) return line;
    const count = Math.max(0, line.count - excess);
    excess -= line.count - count;
    return { ...line, count };
  });
  for (let i = next.length - 1; excess > 0 && i >= 0; i--) {
    const line = next[i]!;
    const taken = Math.min(line.count, excess);
    next[i] = { ...line, count: line.count - taken };
    excess -= taken;
  }
  return next.filter((line) => line.count > 0);
}

/**
 * The shifts a new number is worked out from. A cell that only had its number
 * changed starts from its saved shifts, so that taking someone away and adding
 * them again ends where it began.
 */
export function mixOf(
  lines: readonly NeedLine[],
  saved: readonly NeedLine[],
): readonly NeedLine[] {
  const same = withTotal(saved, cellTotal(lines), null);
  return same && fingerprint(same) === fingerprint(lines) ? saved : lines;
}

const isWeekend = (day: Weekday) => day === "saturday" || day === "sunday";

/**
 * The shift a position gets when an empty cell gets a number: the one saved
 * there, or else the one it uses most on the same kind of day.
 */
export function usualLine(
  { day, positionId }: Cell,
  saved: ReadonlyMap<string, readonly NeedLine[]>,
  current: ReadonlyMap<string, readonly NeedLine[]>,
  shifts: ShiftsById,
): NeedLine | null {
  const usable = (line: NeedLine) => {
    const shift = shifts.get(line.shiftId);
    return shift !== undefined && isActive(shift);
  };
  const here = mainLine(
    (saved.get(cellKey({ day, positionId })) ?? []).filter(usable),
  );
  if (here) return here;
  const days = sundayFirst.filter((other) => other !== day);
  for (const sameKind of [true, false]) {
    const found = new Map<string, { line: NeedLine; days: number }>();
    for (const other of days) {
      if ((isWeekend(other) === isWeekend(day)) !== sameKind) continue;
      const key = cellKey({ day: other, positionId });
      const line = mainLine(
        (current.get(key) ?? saved.get(key) ?? []).filter(usable),
      );
      if (!line) continue;
      const entry = found.get(lineKey(line));
      if (entry) entry.days += 1;
      else found.set(lineKey(line), { line, days: 1 });
    }
    let best: { line: NeedLine; days: number } | null = null;
    for (const entry of found.values())
      if (!best || entry.days > best.days) best = entry;
    if (best) return best.line;
  }
  return null;
}

/** A stored clock time as "0645". */
export const clock = (time: string) => time.replace(":", "");
const minuteOf = (time: string) => {
  const digits = clock(time);
  return Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4));
};
export const shiftClock = (shift: ShiftTemplate | undefined) =>
  shift
    ? `${clock(shift.start_time)}–${clock(shift.end_time)}`
    : "shift unavailable";
export const shiftTimeOfDay = (
  shift: ShiftTemplate | undefined,
): TimeOfDay | null =>
  shift ? (shift.is_night_shift ? "night" : shift.time_of_day) : null;

const joined = (words: readonly string[]) =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** "Sat and Sun", or "Mon to Fri" for three or more days in a row. */
export function dayList(days: readonly Weekday[]) {
  const order = (day: Weekday) => (sundayFirst.indexOf(day) + 6) % 7;
  const sorted = [...days].sort((a, b) => order(a) - order(b));
  const names = sorted.map((day) => shortWeekdays[sundayFirst.indexOf(day)]!);
  const run =
    sorted.length > 2 &&
    sorted.every((day, i) => order(day) === order(sorted[0]!) + i);
  return run ? `${names[0]} to ${names.at(-1)}` : joined(names);
}

/**
 * The hours a position works: those of most of its days, then the days that
 * differ. "1900–0700, Sat and Sun from 1930, Wed from 0015".
 */
export function hoursNote(
  linesOn: (day: Weekday) => readonly NeedLine[],
  shifts: ShiftsById,
): string {
  const groups = new Map<
    string,
    { lines: readonly NeedLine[]; days: Weekday[] }
  >();
  for (const day of sundayFirst) {
    const lines = linesOn(day);
    if (!lines.length) continue;
    const key = lines.map(lineKey).sort().join(";");
    const group = groups.get(key);
    if (group) group.days.push(day);
    else groups.set(key, { lines, days: [day] });
  }
  const [base, ...others] = [...groups.values()].sort(
    (a, b) => b.days.length - a.days.length,
  );
  if (!base) return "Not in the normal week";
  const times = (lines: readonly NeedLine[]) =>
    joined([
      ...new Set(lines.map((line) => shiftClock(shifts.get(line.shiftId)))),
    ]);
  const only = (lines: readonly NeedLine[]) =>
    lines.length === 1 ? shifts.get(lines[0]!.shiftId) : undefined;
  const usual = only(base.lines);
  const exceptions = others.map(({ lines, days }) => {
    const shift = only(lines);
    if (!shift || !usual) return `${dayList(days)} ${times(lines)}`;
    // Two shifts can have the same clock times and differ in name only.
    if (shift.end_time === usual.end_time)
      return shift.start_time === usual.start_time
        ? `${dayList(days)} ${shift.name}`
        : `${dayList(days)} from ${clock(shift.start_time)}`;
    return `${dayList(days)} ${times(lines)}`;
  });
  return [times(base.lines), ...exceptions].join(", ");
}

const WEEK = 7 * DAY;

/** People at work in each minute of the week, from Sunday 0000. */
export function peopleAtWork(
  cells: Iterable<{ day: Weekday; lines: readonly NeedLine[] }>,
  shifts: ShiftsById,
): readonly number[] {
  const minutes = new Array<number>(WEEK).fill(0);
  for (const { day, lines } of cells)
    for (const line of lines) {
      const shift = shifts.get(line.shiftId);
      if (!shift) continue;
      const midnight = sundayFirst.indexOf(day) * DAY;
      const start = midnight + line.start * DAY + minuteOf(shift.start_time);
      const end = midnight + line.end * DAY + minuteOf(shift.end_time);
      for (let minute = start; minute < end; minute++)
        minutes[minute % WEEK]! += line.count;
    }
  return minutes;
}

/** The charts start at 0600, in the last hour of the night shift. */
const PROFILE_START = 6 * 60;

export interface Stretch {
  /** Minutes from the start of the profile. */
  readonly from: number;
  readonly to: number;
  readonly people: number;
}

/** One day from 0600 to 0600, as stretches with the same number of people. */
export function dayProfile(
  week: readonly number[],
  day: Weekday,
): readonly Stretch[] {
  const first = sundayFirst.indexOf(day) * DAY + PROFILE_START;
  const at = (minute: number) => week[(first + minute) % WEEK] ?? 0;
  const stretches: Stretch[] = [];
  let from = 0;
  for (let to = 1; to <= DAY; to++)
    if (to === DAY || at(to) !== at(from)) {
      stretches.push({ from, to, people: at(from) });
      from = to;
    }
  return stretches;
}

/** Clock time of a minute in a day's profile. */
export function profileClock(minute: number) {
  const time = (minute + PROFILE_START) % DAY;
  return `${String(Math.floor(time / 60)).padStart(2, "0")}${String(time % 60).padStart(2, "0")}`;
}

/** What everyone's weekly minimum adds up to. */
export function minimumsTotal(employees: readonly Employee[]) {
  let minutes = 0;
  let people = 0;
  let countedInShifts = 0;
  for (const person of employees) {
    const weeks = person.minimum_period === "two_week" ? 2 : 1;
    if (person.minimum_period === "none") continue;
    if (person.minimum_paid_minutes) {
      minutes += person.minimum_paid_minutes / weeks;
      people += 1;
    } else if (person.minimum_assignment_count) countedInShifts += 1;
  }
  return { minutes, people, countedInShifts };
}

export type SaveStep =
  | {
      readonly kind: "create";
      readonly key: string;
      readonly data: CoverageItemData;
    }
  | {
      readonly kind: "update";
      readonly key: string;
      readonly row: CoverageItem;
      readonly data: CoverageItemData;
    }
  | {
      readonly kind: "archive";
      readonly key: string;
      readonly row: CoverageItem;
    };

/**
 * The writes that turn the saved cells into the changed ones. Removals come
 * last, because a day has to keep at least one shift at every moment.
 */
export function saveSteps(
  week: WeekPlans,
  changed: Edits,
  positions: ReadonlyMap<string, Position>,
): readonly SaveStep[] {
  const steps: SaveStep[] = [];
  const removals: SaveStep[] = [];
  for (const [key, { lines }] of changed) {
    const { day, positionId } = cellOf(key);
    const plan = week[day];
    if (!plan) continue;
    const wanted = new Map(lines.map((line) => [lineKey(line), line]));
    const spare: CoverageItem[] = [];
    for (const item of plan.items) {
      if (item.shift_position_id !== positionId) continue;
      const line = itemLine(item);
      const match = wanted.get(lineKey(line));
      wanted.delete(lineKey(line));
      if (!match) spare.push(item);
      else if (match.count !== line.count)
        steps.push({
          kind: "update",
          key,
          row: item,
          data: { ...coverageItemData(item), required_count: match.count },
        });
    }
    for (const line of wanted.values()) {
      const change = {
        shift_template_id: line.shiftId,
        required_count: line.count,
        actual_start_day_offset: line.start,
        actual_end_day_offset: line.end,
      };
      // A swapped shift keeps its record, and with it the note and label.
      const row = spare.shift();
      if (row)
        steps.push({
          kind: "update",
          key,
          row,
          data: { ...coverageItemData(row), ...change },
        });
      else
        steps.push({
          kind: "create",
          key,
          data: {
            ...change,
            coverage_template_id: plan.template.id,
            shift_position_id: positionId,
            display_label: null,
            sort_order: positions.get(positionId)?.sort_order ?? 0,
            active_status: "active",
            notes: null,
          },
        });
    }
    for (const row of spare) removals.push({ kind: "archive", key, row });
  }
  return [...steps, ...removals];
}

export const positionCode = (position: Position | undefined) =>
  position ? position.display_label || position.name : "Unknown position";

/** "T3 on Monday". */
export function cellName(
  key: string,
  positions: ReadonlyMap<string, Position>,
) {
  const { day, positionId } = cellOf(key);
  return `${positionCode(positions.get(positionId))} on ${weekdayLabels[day]}`;
}
