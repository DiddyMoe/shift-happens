import { localTimeMinutes, parseLocalTime } from "../lib/localTime";
import type { EntryData, PtoEntry } from "../lib/availabilityPto";
import {
  addLocalDays,
  moveDate,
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
  return moveDate(date, -1) || date;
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
  return moveDate(entry.end_date, 1) || entry.end_date;
}

export function entryHours(entry: Pick<EntryData, "start_time" | "end_time">) {
  if (!entry.start_time || !entry.end_time) return "All day";
  return `${entry.start_time}–${entry.end_time}${entry.end_time < entry.start_time ? " overnight" : ""}`;
}

/** Describe only the part of a repeating entry that falls on this calendar day. */
export function entryHoursOnDate(entry: EntryData, date: string) {
  const { start_time: start, end_time: end } = entry;
  if (!start || !end || end > start) return entryHours(entry);
  const parts = [];
  if (date > entry.start_date && end !== "0000") parts.push(`0000–${end}`);
  if (date <= entry.end_date) parts.push(`${start}–midnight`);
  return parts.join(" and ");
}

/** Index a contiguous calendar window once, including overnight carry-in. */
export function entryDatesInWindow(dates: readonly string[]) {
  const index = new Map(dates.map((date, i) => [date, i]));
  return (entry: EntryData, last = lastTouchedDate(entry)) => {
    const first = dates[0];
    if (!first || last < first) return [];
    const start = entry.start_date < first ? 0 : index.get(entry.start_date);
    if (start === undefined) return [];
    const end = index.get(last);
    return dates.slice(start, end === undefined ? dates.length : end + 1);
  };
}

// Compare the repeated windows without expanding a long absence into days.
// Only the same source date or an adjacent one can overlap.
function entryWindow(entry: EntryData) {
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

function windowsOverlap(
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

// Both the team timeline and the editor receive approved entries in
// list_pto's start-date order. Parse each approved interval just once.
export function approvedWindows(
  entries: readonly PtoEntry[],
  active: (id: string) => boolean,
) {
  let latestEnd = -Infinity;
  const approved = [];
  for (const p of entries) {
    if (!active(p.employee_id)) continue;
    const window = entryWindow(p);
    // End dates need not be sorted. Keep the furthest end seen so far
    // so a long absence cannot be skipped behind several short ones.
    latestEnd = Math.max(latestEnd, window.last);
    approved.push({
      employeeId: p.employee_id,
      entryId: p.id,
      window,
      latestEnd,
    });
  }
  return approved;
}

/** Coworkers whose entries in `approved` overlap `entry`, by employee id. */
export function overlappingCoworkerIds(
  entry: EntryData,
  approved: ReturnType<typeof approvedWindows>,
  editedId?: string,
) {
  const window = entryWindow(entry);
  const others = new Set<string>();
  // Skip expired entries for each request, allowing one day for overnight PTO.
  let first = 0,
    limit = approved.length;
  while (first < limit) {
    const mid = Math.floor((first + limit) / 2);
    if (approved[mid]!.latestEnd + 1 < window.first) first = mid + 1;
    else limit = mid;
  }
  for (let i = first; i < approved.length; i++) {
    const other = approved[i]!;
    if (other.window.first > window.last + 1) break;
    if (
      other.window.last + 1 < window.first ||
      other.entryId === editedId ||
      other.employeeId === entry.employee_id ||
      others.has(other.employeeId)
    )
      continue;
    if (windowsOverlap(window, other.window)) others.add(other.employeeId);
  }
  return others;
}

export function overlappingCoworkers(
  entry: EntryData,
  approved: ReturnType<typeof approvedWindows>,
  editedId?: string,
) {
  return overlappingCoworkerIds(entry, approved, editedId).size;
}
