import { MONTH_NAMES, shortMonths, weekdayNames } from "../lib/calendar";
import {
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { dayText } from "../employees/sentences";

export { dayText };

/** "Thursday, December 24" */
export function longDay(date: string) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return date;
  const { month, day } = parsed.value;
  return `${weekdayNames[localWeekday(parsed.value)]}, ${MONTH_NAMES[month - 1]} ${day}`;
}

/** "Dec 6" */
export function monthDay(date: string) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return date;
  return `${shortMonths[parsed.value.month - 1]} ${parsed.value.day}`;
}

/** "Sunday" */
export function weekdayText(date: string) {
  const parsed = parseLocalDate(date);
  return parsed.ok ? weekdayNames[localWeekday(parsed.value)]! : date;
}

/** Days from one date to a later one; negative when `to` is earlier. */
export function daysBetween(from: string, to: string) {
  const a = parseLocalDate(from);
  const b = parseLocalDate(to);
  return a.ok && b.ok
    ? localDateOrdinal(b.value) - localDateOrdinal(a.value)
    : 0;
}

/** "Tue Jan 5", or "Fri Jan 22 – Mon Jan 25" */
export function rangeText(first: string, last: string) {
  return first === last
    ? dayText(first)
    : `${dayText(first)} – ${dayText(last)}`;
}

function listOf(items: readonly string[], word: "and" | "or") {
  return items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} ${word} ${items.at(-1)!}`;
}
/** "a", "a and b", "a, b and c" */
export const andList = (items: readonly string[]) => listOf(items, "and");
/** "a", "a or b", "a, b or c" */
export const orList = (items: readonly string[]) => listOf(items, "or");

/** Sorted dates, naming a month once: "Jan 21 and 22", "Jan 30 and Feb 1".
 * A long list becomes "Jan 21 to Feb 4". */
export function datesText(dates: readonly string[]) {
  const days = [...new Set(dates)].sort();
  if (days.length === 1) return dayText(days[0]!);
  if (days.length > 4)
    return `${monthDay(days[0]!)} to ${monthDay(days.at(-1)!)}`;
  return andList(
    days.map((date, i) =>
      i > 0 && days[i - 1]!.slice(0, 7) === date.slice(0, 7)
        ? String(Number(date.slice(8)))
        : monthDay(date),
    ),
  );
}

const numberWords = [
  "no",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];
/** "Two" at the start of a card title; digits from eleven on. */
export function countWord(count: number) {
  const word = numberWords[count];
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : String(count);
}
