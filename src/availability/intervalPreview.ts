import { dayText } from "../inbox/words";
import { localTimeMinutes, parseLocalTime } from "../lib/localTime";
import type { EntryData } from "../lib/availabilityPto";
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
  const from = dayText(data.start_date);
  const to = dayText(data.end_date);
  if (data.is_full_day) {
    if (!dayAfterLast.ok) return "Choose a last date before 9999-12-31.";
    return oneDay ? `All day on ${from}.` : `All day from ${from} to ${to}.`;
  }
  const { start_time: start, end_time: end } = data;
  if (!start || !end || start === end)
    return "Choose a start and end time. They can't be the same.";
  const dates = oneDay ? `on ${from}` : `on each date from ${from} to ${to}`;
  if (end > start) return `${start}–${end} ${dates}.`;
  if (!dayAfterLast.ok) return "Choose a last date before 9999-12-31.";
  const until = dayText(formatLocalDate(dayAfterLast.value));
  return oneDay
    ? `${start}–${end} overnight, starting ${from} and ending ${until}.`
    : `${start}–${end} overnight, starting ${dates}. The last one ends ${until}.`;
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

/** Index ascending dates once, including overnight carry-in. A board can leave
 * days out, so an entry may start or end on a day that is not listed. */
export function entryDatesInWindow(dates: readonly string[]) {
  const index = new Map(dates.map((date, i) => [date, i]));
  const firstAfter = (date: string) => {
    const next = dates.findIndex((d) => d > date);
    return next < 0 ? dates.length : next;
  };
  return (entry: EntryData, last = lastTouchedDate(entry)) => {
    const first = dates[0];
    if (!first || last < first) return [];
    const start =
      entry.start_date < first
        ? 0
        : (index.get(entry.start_date) ?? firstAfter(entry.start_date));
    const end = index.get(last);
    return dates.slice(start, end === undefined ? firstAfter(last) : end + 1);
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

// Entries have to be in start-date order, as list_pto returns them. Parse each
// interval just once.
export function approvedWindows(
  entries: readonly (EntryData & { readonly id: string })[],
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
