import { localTimeMinutes, parseLocalTime } from "../lib/localTime";
import type { EntryData } from "../lib/availabilityPto";
import {
  addLocalDays,
  formatLocalDate,
  localDateOrdinal,
  parseLocalDate,
} from "../lib/localDate";

/**
 * What an entry covers, in words, or what to fix before it can be saved.
 * A full day runs to midnight; a partial day repeats the same hours on every
 * date in the range, and an end time before the start time ends the next day.
 */
export function intervalPreview(data: EntryData): string {
  const first = parseLocalDate(data.start_date);
  const last = parseLocalDate(data.end_date);
  if (!first.ok || !last.ok || data.start_date > data.end_date)
    return "Choose a first and last date. The last date can't be before the first.";
  const oneDay = data.start_date === data.end_date;
  const dayAfterLast = addLocalDays(last.value, 1);
  if (data.is_full_day) {
    if (!dayAfterLast.ok) return "Choose a last date before 9999-12-31.";
    return oneDay
      ? `All day on ${data.start_date}.`
      : `All day from ${data.start_date} through ${data.end_date}.`;
  }
  const { start_time: start, end_time: end } = data;
  if (!start || !end || start === end)
    return "Choose a start and end time. They can't be the same.";
  const dates = oneDay
    ? `on ${data.start_date}`
    : `on each date from ${data.start_date} through ${data.end_date}`;
  if (end > start) return `${start}–${end} ${dates}.`;
  if (!dayAfterLast.ok) return "Choose a last date before 9999-12-31.";
  return oneDay
    ? `${start}–${end} overnight, starting ${data.start_date} and ending ${formatLocalDate(dayAfterLast.value)}.`
    : `${start}–${end} overnight, starting ${dates}. The last one ends ${formatLocalDate(dayAfterLast.value)}.`;
}

export function previousDate(date: string) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return date;
  const prior = addLocalDays(parsed.value, -1);
  return prior.ok ? formatLocalDate(prior.value) : date;
}

/** Source dates repeat inclusively. Midnight itself belongs to neither
 * the preceding shift's carry-over nor the previous day's PTO. */
export function lastTouchedDate(entry: EntryData) {
  if (
    !entry.start_time ||
    !entry.end_time ||
    entry.end_time === "0000" ||
    entry.end_time >= entry.start_time
  )
    return entry.end_date;
  const last = parseLocalDate(entry.end_date);
  if (!last.ok) return entry.end_date;
  const tomorrow = addLocalDays(last.value, 1);
  return tomorrow.ok ? formatLocalDate(tomorrow.value) : entry.end_date;
}

export function entryHours(entry: EntryData) {
  if (!entry.start_time || !entry.end_time) return "All day";
  return `${entry.start_time}–${entry.end_time}${entry.end_time < entry.start_time ? " overnight" : ""}`;
}

// Compare the repeated windows without expanding a long absence into days.
// Only the same source date or an adjacent one can overlap.
export function entryWindow(entry: EntryData) {
  const first = parseLocalDate(entry.start_date);
  const last = parseLocalDate(entry.end_date);
  if (!first.ok || !last.ok) throw new Error("Invalid absence dates.");
  const start = parseLocalTime(entry.start_time ?? "0000");
  const end = parseLocalTime(entry.end_time ?? "0000");
  if (!start.ok || !end.ok) throw new Error("Invalid absence times.");
  const from = localTimeMinutes(start.value);
  const to = localTimeMinutes(end.value);
  return {
    first: localDateOrdinal(first.value),
    last: localDateOrdinal(last.value),
    from,
    to: to <= from ? to + 1440 : to,
  };
}

export function windowsOverlap(
  left: ReturnType<typeof entryWindow>,
  right: ReturnType<typeof entryWindow>,
) {
  for (let offset = -1; offset <= 1; offset++) {
    // right's source day = left's source day + offset.
    if (
      left.first + offset <= right.last &&
      left.last + offset >= right.first &&
      left.from < right.to + offset * 1440 &&
      right.from + offset * 1440 < left.to
    )
      return true;
  }
  return false;
}
