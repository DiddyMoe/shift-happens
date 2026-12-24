import { shortMonths, weekdayNames } from "../lib/calendar";
import {
  formatLocalDate,
  LocalDate,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { dateSpanLabel } from "../lib/board";
import { daysBetween, monthDay } from "../inbox/words";
import { MONTH_WORDS } from "./words";

/** The open schedule's days, which decide what a date without a year means. */
export interface Span {
  readonly first: string;
  readonly last: string;
  readonly today: string;
}
export interface Days {
  readonly first: string;
  readonly last: string;
}
export type DateReading =
  | { readonly kind: "none" }
  | ({ readonly kind: "days" } & Days)
  | {
      readonly kind: "ask";
      readonly question: string;
      readonly choices: readonly Days[];
      /** The words asked about, which a choice replaces. */
      readonly at: readonly number[];
    }
  | { readonly kind: "problem"; readonly message: string };

/** A day as it was typed. The missing parts come from the schedule. */
interface DayRef {
  readonly date?: string;
  readonly year?: number;
  readonly month?: number;
  readonly day?: number;
  readonly weekday?: number;
  readonly next?: boolean;
}
interface DateItem {
  readonly start: DayRef;
  readonly end: DayRef | null;
  readonly at: readonly number[];
}

export const WEEKDAY_WORDS: ReadonlyMap<string, number> = new Map(
  [
    ["sun", "sunday"],
    ["mon", "monday"],
    ["tue", "tues", "tuesday"],
    ["wed", "weds", "wednesday"],
    ["thu", "thur", "thurs", "thursday"],
    ["fri", "friday"],
    ["sat", "saturday"],
  ].flatMap((words, i) => words.map((word) => [word, i] as const)),
);
const RELATIVE_WORDS: ReadonlyMap<string, number> = new Map([
  ["today", 0],
  ["tomorrow", 1],
  ["tmrw", 1],
]);
const RANGE_WORDS: ReadonlySet<string> = new Set([
  "-",
  "to",
  "through",
  "thru",
  "until",
  "till",
  "til",
]);
export const DATE_WORDS: readonly string[] = [
  ...MONTH_WORDS.keys(),
  ...WEEKDAY_WORDS.keys(),
  ...RELATIVE_WORDS.keys(),
  "next",
];

/** The longest stretch a typed end day may run on into the next month. */
const LONGEST_CARRY = 21;
/** The same for "dec 14 to jan 10". "feb 5 to jan 8" is more likely a slip. */
const LONGEST_CARRY_WITH_MONTH = 183;

function dayNumber(key: string | null) {
  const day = Number(/^(\d{1,2})(?:st|nd|rd|th)?$/.exec(key ?? "")?.[1] ?? 0);
  return day >= 1 && day <= 31 ? day : null;
}

/** What a word means in this schedule besides a date. */
interface OtherMeanings {
  /** Tells the month May from a May. */
  readonly isPerson: (key: string) => boolean;
  /** Tells a shift called "5" from the 5th. */
  readonly isShift: (key: string) => boolean;
  /** Tells the shift time 2000 from the year. */
  readonly isClock: (key: string) => boolean;
}

/**
 * Every date in the text. `keyAt` is null outside the text and for words that
 * already belong to a name.
 */
export function readDateItems(
  keyAt: (index: number) => string | null,
  length: number,
  span: Span,
  { isPerson, isShift, isClock }: OtherMeanings,
): readonly DateItem[] {
  const years = [span.first, span.last].map((date) => date.slice(0, 4));
  const months = new Set(datesIn(span).map((date) => Number(date.slice(5, 7))));
  function monthAt(i: number) {
    const key = keyAt(i);
    const month = key === null ? undefined : MONTH_WORDS.get(key);
    if (key === null || month === undefined) return null;
    return !months.has(month) && isPerson(key) ? null : month;
  }
  function yearAt(i: number) {
    const key = keyAt(i);
    return key !== null &&
      (years.includes(key) || (/^(19|20)\d{2}$/.test(key) && !isClock(key)))
      ? Number(key)
      : null;
  }
  interface TypedDay {
    readonly ref: DayRef;
    readonly end: number;
  }
  /** The same day with its year, when it has a month and the year is next. */
  function withYear(ref: DayRef, end: number): TypedDay {
    const year =
      ref.month === undefined || ref.year !== undefined ? null : yearAt(end);
    return year === null
      ? { ref, end }
      : { ref: { ...ref, year }, end: end + 1 };
  }
  /** A day without a weekday. */
  function plainDayAt(i: number): TypedDay | null {
    const key = keyAt(i);
    if (key === null) return null;
    const relative = RELATIVE_WORDS.get(key);
    if (relative !== undefined)
      return { ref: { date: moveDate(span.today, relative) }, end: i + 1 };
    if (/^\d{4}-\d{2}-\d{2}$/.test(key))
      return parseLocalDate(key).ok ? { ref: { date: key }, end: i + 1 } : null;
    const slash = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(key);
    if (slash) {
      const [, month, day, year] = slash;
      return withYear(
        {
          month: Number(month),
          day: Number(day),
          ...(year ? { year: Number(year.padStart(4, "20")) } : {}),
        },
        i + 1,
      );
    }
    const month = monthAt(i);
    if (month !== null) {
      const day = dayNumber(keyAt(i + 1));
      return day === null ? null : withYear({ month, day }, i + 2);
    }
    const day = dayNumber(key);
    if (day === null) return null;
    const after = monthAt(i + 1);
    // In "5 jan 9" the month belongs to the 9.
    return after !== null &&
      (dayNumber(keyAt(i + 2)) === null || monthAt(i + 3) !== null)
      ? withYear({ month: after, day }, i + 2)
      : { ref: { day }, end: i + 1 };
  }
  function dayAt(i: number): TypedDay | null {
    const key = keyAt(i);
    if (key === null) return null;
    const plain = plainDayAt(i);
    if (plain) {
      const { ref, end } = plain;
      // "jan 21 thu" is one day said twice. In "5 tue 6" Tuesday is the 6th.
      const weekday = WEEKDAY_WORDS.get(keyAt(end) ?? "");
      return weekday === undefined ||
        ref.day === undefined ||
        (ref.month === undefined && isShift(key)) ||
        plainDayAt(end + 1)?.ref.day !== undefined
        ? plain
        : withYear({ ...ref, weekday }, end + 1);
    }
    const isNext = key === "next";
    const at = isNext || key === "this" ? i + 1 : i;
    const weekday = WEEKDAY_WORDS.get(keyAt(at) ?? "");
    if (weekday === undefined) return null;
    if (isNext) return { ref: { weekday, next: true }, end: at + 1 };
    const rest = plainDayAt(at + 1);
    return rest?.ref.day !== undefined
      ? { ref: { ...rest.ref, weekday }, end: rest.end }
      : { ref: { weekday }, end: at + 1 };
  }
  /** "jan 5-8, 2027" and "dec 30 to jan 2, 2027" say one year for both days. */
  function rangeWithYear(start: DayRef, last: TypedDay) {
    const { month, day = 0 } = start;
    const end = last.ref;
    if (month === undefined || start.year !== undefined || !end.day)
      return { start, stop: last.end };
    const year = end.month === undefined ? yearAt(last.end) : end.year;
    if (year === null || year === undefined) return { start, stop: last.end };
    const endMonth = end.month ?? (end.day < day ? (month % 12) + 1 : month);
    return {
      start: { ...start, year: endMonth < month ? year - 1 : year },
      stop: end.month === undefined ? last.end + 1 : last.end,
    };
  }
  const items: DateItem[] = [];
  for (let i = 0; i < length;) {
    const start = dayAt(i);
    if (!start) {
      i++;
      continue;
    }
    const between = keyAt(start.end);
    const end =
      between !== null && RANGE_WORDS.has(between)
        ? dayAt(start.end + 1)
        : null;
    const { start: first, stop } = end
      ? rangeWithYear(start.ref, end)
      : { start: start.ref, stop: start.end };
    items.push({
      start: first,
      end: end?.ref ?? null,
      at: Array.from({ length: stop - i }, (_, n) => i + n),
    });
    i = stop;
  }
  return items;
}

const weekdayOf = (date: string) => {
  const parsed = parseLocalDate(date);
  return parsed.ok ? localWeekday(parsed.value) : 0;
};
const isInside = ({ first, last }: Days, date: string) =>
  first <= date && date <= last;
function datesIn({ first, last }: Days): readonly string[] {
  return Array.from({ length: daysBetween(first, last) + 1 }, (_, i) =>
    moveDate(first, i),
  );
}
function dateOf(year: number, month: number, day: number) {
  const date = LocalDate.fromParts(year, month, day);
  return date.ok ? formatLocalDate(date.value) : null;
}

type Found =
  | { readonly dates: readonly string[]; readonly question?: string }
  | { readonly problem: string };
const one = (date: string): Found => ({ dates: [date] });

function noSuchDay(month: number, day: number): Found {
  const name = shortMonths[month - 1];
  return {
    problem: `There is no ${name ? `${name} ${day}` : `month ${month}`}.`,
  };
}

/** "Jan 15 is a Friday, not a Thursday." */
function wrongWeekday(date: string, weekday: number) {
  return `${monthDay(date)} is a ${weekdayNames[weekdayOf(date)]}, not a ${weekdayNames[weekday]}.`;
}

/** The day a single date means in this schedule, or the ones it could. */
function findDay(ref: DayRef, span: Span): Found {
  const { weekday, day, month } = ref;
  if (ref.date !== undefined)
    return ref.date ? one(ref.date) : { problem: "That date can’t be used." };
  if (day === undefined)
    return weekday === undefined
      ? { problem: "That date can’t be used." }
      : findWeekday(weekday, ref.next ?? false, span);
  let dates: readonly string[];
  if (month === undefined) {
    dates = datesIn(span).filter((date) => Number(date.slice(8)) === day);
    if (dates.length === 0)
      return {
        problem: `There is no day ${day} in ${dateSpanLabel(span.first, span.last)}.`,
      };
  } else {
    const firstYear = Number(span.first.slice(0, 4));
    const years =
      ref.year === undefined
        ? [firstYear, firstYear + 1, firstYear - 1]
        : [ref.year];
    const all = years.flatMap((year) => dateOf(year, month, day) ?? []);
    if (all.length === 0) return noSuchDay(month, day);
    const inside = all.filter((date) => isInside(span, date));
    // Outside the schedule, the nearest year is the one that was meant.
    const away = (date: string) => Math.abs(daysBetween(span.first, date));
    dates =
      inside.length > 0
        ? inside
        : [all.reduce((a, b) => (away(b) < away(a) ? b : a))];
  }
  if (weekday !== undefined) {
    const same = dates.filter((date) => weekdayOf(date) === weekday);
    if (same.length === 0) {
      const [date] = dates;
      const near = [-3, -2, -1, 1, 2, 3]
        .map((days) => moveDate(date!, days))
        .filter((other) => weekdayOf(other) === weekday);
      return {
        dates: [date!, ...near],
        question: `${wrongWeekday(date!, weekday)} Which day?`,
      };
    }
    dates = same;
  }
  return dates.length === 1 ? { dates } : { dates, question: "Which day?" };
}

function findWeekday(weekday: number, next: boolean, span: Span): Found {
  const name = weekdayNames[weekday]!;
  const { today } = span;
  const ahead = (weekday - weekdayOf(today) + 7) % 7;
  if (ahead === 0 && !next && isInside(span, today)) {
    const later = moveDate(today, 7);
    return isInside(span, later)
      ? { dates: [today, later], question: `Today or next ${name}?` }
      : one(today);
  }
  const date = next
    ? moveDate(today, 7 - weekdayOf(today) + weekday)
    : moveDate(today, ahead || 7);
  if (isInside(span, date)) return one(date);
  const dates = datesIn(span).filter((day) => weekdayOf(day) === weekday);
  if (dates.length === 0)
    return {
      problem: `There is no ${name} in ${dateSpanLabel(span.first, span.last)}.`,
    };
  return dates.length === 1 ? { dates } : { dates, question: `Which ${name}?` };
}

/** The end of a range, counted on from its first day. */
function findEnd(ref: DayRef, first: string, span: Span): Found {
  const backwards = { problem: "The last day is before the first." };
  let date: string | null;
  if (ref.day === undefined) {
    if (ref.weekday === undefined || ref.next) {
      const found = findDay(ref, span);
      if ("problem" in found || found.dates.length !== 1) return found;
      date = found.dates[0]!;
    } else {
      const ahead = (ref.weekday - weekdayOf(first) + 7) % 7;
      return one(moveDate(first, ahead || 7));
    }
  } else {
    let year = ref.year ?? Number(first.slice(0, 4));
    let month = ref.month ?? Number(first.slice(5, 7));
    date = dateOf(year, month, ref.day);
    if (date === null) return noSuchDay(month, ref.day);
    if (date < first && ref.year === undefined) {
      if (ref.month !== undefined) year++;
      else if (month === 12) {
        year++;
        month = 1;
      } else month++;
      date = dateOf(year, month, ref.day);
      const longest =
        ref.month === undefined ? LONGEST_CARRY : LONGEST_CARRY_WITH_MONTH;
      if (date === null || daysBetween(first, date) > longest) return backwards;
    }
  }
  if (date < first) return backwards;
  if (ref.weekday !== undefined && weekdayOf(date) !== ref.weekday)
    return { problem: wrongWeekday(date, ref.weekday) };
  return one(date);
}

/**
 * "jan 21", "jan 21-22", "jan 30 to feb 2": what a choice writes. The years are
 * added when the days would be read as others without them, as in a schedule
 * that has two of the same date.
 */
export function typedDays({ first, last }: Days, span: Span) {
  const refOf = (date: string): DayRef => ({
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8)),
  });
  const isOnly = (found: Found, date: string) =>
    !("problem" in found) &&
    found.dates.length === 1 &&
    found.dates[0] === date;
  const isClear =
    isOnly(findDay(refOf(first), span), first) &&
    (first === last || isOnly(findEnd(refOf(last), first, span), last));
  const typed = (date: string) =>
    monthDay(date).toLowerCase() + (isClear ? "" : ` ${date.slice(0, 4)}`);
  if (first === last) return typed(first);
  return isClear && first.slice(0, 7) === last.slice(0, 7)
    ? `${typed(first)}-${Number(last.slice(8))}`
    : `${typed(first)} to ${typed(last)}`;
}

/** The start of a range whose end says more, as in "21 to jan 23". */
function findStart(ref: DayRef, last: string): string | null {
  for (let back = 0; back <= LONGEST_CARRY; back++) {
    const date = moveDate(last, -back);
    if (
      ref.day === undefined
        ? back > 0 && weekdayOf(date) === ref.weekday
        : Number(date.slice(8)) === ref.day &&
          (ref.weekday === undefined || weekdayOf(date) === ref.weekday)
    )
      return date;
  }
  return null;
}

function readItem({ start, end, at }: DateItem, span: Span): DateReading {
  const reading = (
    found: Found,
    lastOf: (first: string) => Found,
  ): DateReading => {
    if ("problem" in found) return { kind: "problem", message: found.problem };
    const ranges: Days[] = [];
    let question = found.question;
    for (const first of found.dates) {
      const ends = lastOf(first);
      if ("problem" in ends) {
        if (found.dates.length === 1)
          return { kind: "problem", message: ends.problem };
        continue;
      }
      question ??= ends.question;
      for (const last of ends.dates)
        if (last >= first) ranges.push({ first, last });
    }
    const [only] = ranges;
    if (!only)
      return { kind: "problem", message: "The last day is before the first." };
    return ranges.length === 1 && question === undefined
      ? { kind: "days", ...only }
      : {
          kind: "ask",
          question: question ?? "Which days?",
          choices: ranges.slice(0, 8),
          at,
        };
  };
  const from = findDay(start, span);
  if (!end) return reading(from, one);
  const isFixed = (ref: DayRef) =>
    ref.month !== undefined || ref.date !== undefined;
  // "next mon" is that Monday, not the last one before the end.
  const isNext = start.next && "dates" in from && from.dates.length === 1;
  if (!isFixed(start) && !isNext && isFixed(end)) {
    const last = findDay(end, span);
    if ("problem" in last) return { kind: "problem", message: last.problem };
    if (last.dates.length === 1) {
      const first = findStart(start, last.dates[0]!);
      return first === null
        ? { kind: "problem", message: "The last day is before the first." }
        : { kind: "days", first, last: last.dates[0]! };
    }
  }
  return reading(from, (first) => findEnd(end, first, span));
}

/** What all typed dates mean together. */
export function readDates(items: readonly DateItem[], span: Span): DateReading {
  const [only] = items;
  if (!only) return { kind: "none" };
  const read: Days[] = [];
  for (const item of items) {
    const before = read.at(-1);
    // "jan 21, 22": the 22nd of the same month.
    const isBare =
      !item.end && item.start.day !== undefined && !("month" in item.start);
    if (before && isBare) {
      const found = findEnd(item.start, before.last, span);
      if (!("problem" in found) && found.dates.length === 1) {
        const [date] = found.dates;
        read.push({ first: date!, last: date! });
        continue;
      }
    }
    const reading = readItem(item, span);
    if (reading.kind !== "days") return reading;
    read.push(reading);
  }
  const days = [...read].sort((a, b) => (a.first < b.first ? -1 : 1));
  const first = days[0]!.first;
  const last = days.reduce((a, b) => (b.last > a ? b.last : a), first);
  return days.every(
    (d, i) => i === 0 || d.first <= moveDate(days[i - 1]!.last, 1),
  )
    ? { kind: "days", first, last }
    : {
        kind: "ask",
        question: "Those days are not next to each other. Which first?",
        choices: days.slice(0, 8),
        at: items.flatMap(({ at }) => at),
      };
}
