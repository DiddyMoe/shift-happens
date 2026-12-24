import { isOpen } from "./board";
import { shortMonths, shortWeekdays } from "./calendar";
import type { TimeOfDay } from "./employees";
import { localDateOrdinal, localWeekday, parseLocalDate } from "./localDate";
import { wallClockMinutes } from "./localDateTime";
import type { Assignment } from "./schedules";
import { TIMES_OF_DAY, timeOfDayOf } from "./timeOfDay";

const HOUR = 60;
const DAY = 24 * HOUR;

/** Minutes count from midnight on the day the shift belongs to, so a night
 * that starts at 0015 the next morning is drawn at the end of that evening. */
export interface ClockShift {
  readonly assignment: Assignment;
  readonly start: number;
  readonly end: number;
  readonly open: boolean;
}

export interface ClockDay {
  readonly date: string;
  readonly weekday: number;
  /** False for a day of a neighboring schedule, or of none. */
  readonly inRange: boolean;
  readonly shifts: readonly ClockShift[];
  readonly filled: number;
}

export interface ClockWeek {
  readonly first: string;
  readonly last: string;
  readonly days: readonly ClockDay[];
  readonly filled: number;
  readonly needed: number;
}

export interface ClockTick {
  readonly minute: number;
  readonly handoff: boolean;
}

export interface HandoffWeeksModel {
  readonly weeks: readonly ClockWeek[];
  /** The first and last minute drawn. Every day shares them. */
  readonly start: number;
  readonly end: number;
  /** When one part of the day hands over to the next, on the drawn clock. */
  readonly handoffs: readonly number[];
  /** Shifts left out because their stored times cannot be read. */
  readonly unreadable: number;
}

/** "Sat Jan 9" */
export function dayTitle(date: string): string {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return date;
  const { month, day } = parsed.value;
  return `${shortWeekdays[localWeekday(parsed.value)]} ${shortMonths[month - 1]} ${day}`;
}

/** "1500", from a date and time. */
export const clockAt = (at: string) => at.slice(11, 16).replace(":", "");
/** "Sat Jan 9, 1500" */
export const dayAndTime = (at: string) =>
  `${dayTitle(at.slice(0, 10))}, ${clockAt(at)}`;

function mostCommon(counts: ReadonlyMap<number, number>) {
  let best: number | null = null;
  for (const [minute, count] of counts) {
    const top = best === null ? 0 : (counts.get(best) ?? 0);
    if (best === null || count > top || (count === top && minute < best))
      best = minute;
  }
  return best;
}

/**
 * The handoff times in the shifts themselves: when most evenings start, when
 * most nights start, and in the morning the day start nearest to when most
 * nights end, so an early opener does not move the morning handoff.
 */
function handoffTimes(shifts: readonly ClockShift[]): number[] {
  const starts: Record<TimeOfDay, Map<number, number>> = {
    day: new Map(),
    evening: new Map(),
    night: new Map(),
  };
  const nightEnds = new Map<number, number>();
  const count = (map: Map<number, number>, minute: number) =>
    map.set(minute, (map.get(minute) ?? 0) + 1);
  for (const { assignment, start, end } of shifts) {
    const time = timeOfDayOf(assignment);
    count(starts[time], start % DAY);
    if (time === "night") count(nightEnds, end % DAY);
  }
  const nightEnd = mostCommon(nightEnds);
  const times = new Set<number>();
  for (const time of TIMES_OF_DAY) {
    let handoff = mostCommon(starts[time]);
    if (time === "day" && nightEnd !== null)
      for (const start of starts.day.keys())
        if (
          handoff !== null &&
          Math.abs(start - nightEnd) < Math.abs(handoff - nightEnd)
        )
          handoff = start;
    if (handoff !== null) times.add(handoff);
  }
  return [...times].sort((a, b) => a - b);
}

export function handoffWeeks(
  dates: readonly string[],
  assignments: readonly Assignment[],
  positionRank: (id: string) => number,
  startDate: string,
  endDate: string,
): HandoffWeeksModel {
  const byDate = new Map<string, ClockShift[]>(dates.map((d) => [d, []]));
  const all: ClockShift[] = [];
  let unreadable = 0;
  let first = 7 * HOUR;
  let last = first + DAY;
  for (const assignment of assignments) {
    const day = byDate.get(assignment.schedule_date);
    if (!day) continue;
    const date = parseLocalDate(assignment.schedule_date);
    const from = wallClockMinutes(assignment.actual_start_datetime);
    const to = wallClockMinutes(assignment.actual_end_datetime);
    if (!date.ok || from === null || to === null || to <= from) {
      unreadable++;
      continue;
    }
    const origin = localDateOrdinal(date.value) * DAY;
    const shift = {
      assignment,
      start: from - origin,
      end: to - origin,
      open: isOpen(assignment),
    };
    day.push(shift);
    all.push(shift);
    first = Math.min(first, shift.start);
    last = Math.max(last, shift.end);
  }

  const weeks: ClockWeek[] = [];
  for (let i = 0; i < dates.length; i += 7) {
    const days = dates.slice(i, i + 7).map((date): ClockDay => {
      const parsed = parseLocalDate(date);
      const shifts = byDate.get(date) ?? [];
      shifts.sort(
        (a, b) =>
          a.start - b.start ||
          a.end - b.end ||
          positionRank(a.assignment.shift_position_id) -
            positionRank(b.assignment.shift_position_id) ||
          a.assignment.coverage_slot_index_snapshot -
            b.assignment.coverage_slot_index_snapshot,
      );
      return {
        date,
        weekday: parsed.ok ? localWeekday(parsed.value) : 0,
        inRange: date >= startDate && date <= endDate,
        shifts,
        filled: shifts.reduce((sum, s) => sum + (s.open ? 0 : 1), 0),
      };
    });
    weeks.push({
      first: days[0]!.date,
      last: days.at(-1)!.date,
      days,
      filled: days.reduce((sum, day) => sum + day.filled, 0),
      needed: days.reduce((sum, day) => sum + day.shifts.length, 0),
    });
  }

  // Leave a little room before the first bar, and half an hour after the
  // last one for the closing label.
  const start = Math.floor((first - 15) / HOUR) * HOUR;
  const end = Math.ceil(last / HOUR) * HOUR + HOUR / 2;
  const handoffs = handoffTimes(all).flatMap((minute) =>
    [minute, minute + DAY].filter((at) => at > start && at <= end),
  );
  return { weeks, start, end, handoffs, unreadable };
}

/** Labels at every handoff, and between them at a regular step. */
export function handoffTicks(
  { start, end, handoffs }: HandoffWeeksModel,
  step: number,
): readonly ClockTick[] {
  const ticks: ClockTick[] = handoffs.map((minute) => ({
    minute,
    handoff: true,
  }));
  const from = handoffs[0] ?? Math.ceil(start / HOUR) * HOUR;
  const first = from - Math.floor((from - start) / step) * step;
  for (let minute = first; minute <= end; minute += step)
    if (handoffs.every((at) => Math.abs(at - minute) >= step * 0.75))
      ticks.push({ minute, handoff: false });
  return ticks.sort((a, b) => a.minute - b.minute);
}
