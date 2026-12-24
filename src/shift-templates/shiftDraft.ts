import type { TimeOfDay } from "../lib/employees";
import {
  localTimeMinutes,
  minutesClock,
  parseLocalTime,
} from "../lib/localTime";
import type { ShiftTemplateData } from "../lib/shiftTemplates";

export interface ShiftTimes {
  readonly start_time: string;
  readonly end_time: string;
}
/** Minutes from the first midnight of the axis. An end after 1440 is on the
 * next day. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

const DAY = 1440;
const HOUR = 60;
const clock = (minute: number) => minutesClock(minute).replace(":", "");
/** What one press of − or + moves. */
const STEP_MINUTES = 15;
/** The axis runs an hour past 0700 on both sides, so shifts that overlap at
 * the change of day stay whole. */
const AXIS: Span = { start: 6 * HOUR, end: 32 * HOUR };

export const timesText = ({ start_time, end_time }: ShiftTimes) =>
  `${start_time}–${end_time}`;

/** Where a shift sits on the axis, or null while its times can't be used. */
export function shiftSpan(times: ShiftTimes): Span | null {
  const from = parseLocalTime(times.start_time);
  const to = parseLocalTime(times.end_time);
  if (!from.ok || !to.ok) return null;
  const start = localTimeMinutes(from.value);
  const length = (localTimeMinutes(to.value) - start + DAY) % DAY;
  if (length === 0) return null;
  // A start before 0600 fits before the axis or a day later, at its end.
  const before = AXIS.start - start;
  const after = start + DAY + length - AXIS.end;
  const shift = before > 0 && Math.max(0, after) < before ? DAY : 0;
  return { start: start + shift, end: start + shift + length };
}

/** The usual axis, made longer by whole hours when a shift needs it. */
export function axisFor(spans: readonly (Span | null)[]): Span {
  let { start, end } = AXIS;
  for (const span of spans) {
    if (!span) continue;
    start = Math.min(start, Math.floor(span.start / HOUR) * HOUR);
    end = Math.max(end, Math.ceil(span.end / HOUR) * HOUR);
  }
  return { start, end };
}

export const axisPercent = (minute: number, axis: Span) =>
  ((minute - axis.start) / (axis.end - axis.start)) * 100;

export const crossesMidnight = (times: ShiftTimes) =>
  times.end_time < times.start_time;

/** Moves one end of a shift to the next quarter hour in that direction. The
 * times come back as they were when the shift would shrink to nothing or fill
 * the whole day. */
export function stepTimes<T extends ShiftTimes>(
  times: T,
  end: keyof ShiftTimes,
  direction: 1 | -1,
): T {
  const span = shiftSpan(times);
  if (!span) return times;
  const minute = end === "start_time" ? span.start : span.end;
  const next =
    direction > 0
      ? (Math.floor(minute / STEP_MINUTES) + 1) * STEP_MINUTES
      : (Math.ceil(minute / STEP_MINUTES) - 1) * STEP_MINUTES;
  const length = end === "start_time" ? span.end - next : next - span.start;
  return length > 0 && length < DAY ? { ...times, [end]: clock(next) } : times;
}

/** Matches "0900–1730", "09:00-17:30" and the like in a shift's name. */
function clockPattern({ start_time, end_time }: ShiftTimes) {
  const time = (text: string) => `${text.slice(0, 2)}:?${text.slice(2)}`;
  return `(?<!\\d)${time(start_time)}(\\s*[-–—]\\s*)${time(end_time)}(?!\\d)`;
}

/** What a shift is called where its times are shown anyway. */
export function shiftTitle(
  shift: ShiftTimes & Pick<ShiftTemplateData, "name" | "display_label">,
): string {
  if (shift.display_label) return shift.display_label;
  const short = shift.name
    .replace(new RegExp(`\\(?${clockPattern(shift)}\\)?`), " ")
    .replace(/\s+/g, " ")
    .trim();
  return short || shift.name;
}

/** Many names carry the shift's times. They follow the times, so a name never
 * says something else than the clock. */
export function renameForTimes(name: string, from: ShiftTimes, to: ShiftTimes) {
  return name.replace(new RegExp(clockPattern(from)), (text, dash: string) => {
    const write = (time: string) =>
      text.includes(":") ? `${time.slice(0, 2)}:${time.slice(2)}` : time;
    return write(to.start_time) + dash + write(to.end_time);
  });
}

/** The color and group a shift has everywhere else in the app. */
export const shiftGroup = (
  shift: Pick<ShiftTemplateData, "is_night_shift" | "time_of_day">,
): TimeOfDay => (shift.is_night_shift ? "night" : shift.time_of_day);

/** A first guess for a new shift, from the middle of its hours. */
export function guessTimeOfDay(times: ShiftTimes): TimeOfDay {
  const span = shiftSpan(times);
  if (!span) return "day";
  const middle = ((span.start + span.end) / 2) % DAY;
  if (middle >= 6 * HOUR && middle < 16 * HOUR) return "day";
  return middle >= 16 * HOUR && middle < 22.5 * HOUR ? "evening" : "night";
}

/** How many of these shifts run in each minute of the day. */
function runningByMinute(shifts: readonly ShiftTimes[]): Uint16Array {
  const running = new Uint16Array(DAY);
  for (const shift of shifts) {
    const span = shiftSpan(shift);
    if (!span) continue;
    for (let minute = span.start; minute < span.end; minute++)
      running[minute % DAY]!++;
  }
  return running;
}

/** The minutes of the day in which more than one shift runs. */
export const overlapMinutes = (shifts: readonly ShiftTimes[]): number =>
  runningByMinute(shifts).filter((count) => count > 1).length;

/** The parts of the day that no shift covers, as clock ranges. */
export function uncoveredHours(shifts: readonly ShiftTimes[]): string[] {
  const running = runningByMinute(shifts);
  const from = running.findIndex((count) => count > 0);
  if (from < 0) return [];
  // Starting inside a shift keeps a gap over midnight in one piece.
  const gaps: string[] = [];
  let gap: number | null = null;
  for (let step = 0; step <= DAY; step++) {
    const open = !running[(from + step) % DAY];
    if (open) gap ??= from + step;
    else if (gap !== null) {
      gaps.push(`${clock(gap)}–${clock(from + step)}`);
      gap = null;
    }
  }
  return gaps;
}
