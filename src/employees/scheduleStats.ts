/** One person's part of one schedule, counted from its shifts. */
import type { TimeOfDay } from "../lib/employees";
import {
  addLocalDays,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import type { Assignment, Schedule } from "../lib/schedules";
import { isWeekendOperationalDate } from "../lib/schedulingPolicy";
import { timeOfDayOf } from "../lib/timeOfDay";

type Dates = Pick<Schedule, "start_date" | "end_date">;

/** Every date of the schedule, first to last. */
export function scheduleDays({ start_date, end_date }: Dates): string[] {
  const start = parseLocalDate(start_date);
  const end = parseLocalDate(end_date);
  if (!start.ok || !end.ok) return [];
  const count = localDateOrdinal(end.value) - localDateOrdinal(start.value) + 1;
  return Array.from({ length: Math.max(0, count) }, (_, offset) => {
    const day = addLocalDays(start.value, offset);
    return day.ok ? formatLocalDate(day.value) : end_date;
  });
}

/** Shifts on each weekday, Sunday first, for each time of day. */
export function usualWeek(shifts: readonly Assignment[]) {
  const counts: Record<TimeOfDay, number[]> = {
    day: Array<number>(7).fill(0),
    evening: Array<number>(7).fill(0),
    night: Array<number>(7).fill(0),
  };
  for (const shift of shifts) {
    const date = parseLocalDate(shift.schedule_date);
    if (!date.ok) continue;
    const row = counts[timeOfDayOf(shift)];
    const weekday = localWeekday(date.value);
    row[weekday] = (row[weekday] ?? 0) + 1;
  }
  return counts;
}

/** The most days in a row with at least one shift. */
function longestRun(shifts: readonly Assignment[]) {
  const days = [...new Set(shifts.map((shift) => shift.schedule_date))]
    .map(parseLocalDate)
    .flatMap((date) => (date.ok ? localDateOrdinal(date.value) : []))
    .sort((a, b) => a - b);
  let longest = 0;
  let run = 0;
  days.forEach((day, index) => {
    run = day - 1 === days[index - 1] ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  return longest;
}

export function scheduleStats(shifts: readonly Assignment[]) {
  return {
    shifts: shifts.length,
    weekends: shifts.filter((s) => isWeekendOperationalDate(s.schedule_date))
      .length,
    nights: shifts.filter((s) => timeOfDayOf(s) === "night").length,
    longestRun: longestRun(shifts),
  };
}

export type ScheduleStats = ReturnType<typeof scheduleStats>;
