import { andList, countWord, dayText, orList, rangeText } from "../inbox/words";
import { dateSpanLabel, isOpen, positionLabel, shiftClock } from "../lib/board";
import type { Assignment } from "../lib/schedules";
import { shiftPlace } from "../schedule/editSentence";
import { typedDays, type Days } from "./dates";
import type { Book, Meaning, Verb } from "./parse";
import { keysOf, rewrite } from "./words";

/**
 * Decides what a typed line asks for in the open schedule. Anything missing or
 * with two meanings becomes a question with choices, never a guess. A choice
 * is only the text that says it clearly, so the field always tells everything.
 */

export type Choice = { readonly label: string } & (
  { readonly text: string } | { readonly scheduleId: string }
);
export type Action =
  | { readonly kind: "go"; readonly date: string }
  | { readonly kind: "person"; readonly id: string }
  | {
      readonly kind: "assign";
      readonly id: string;
      readonly row: Assignment;
      /** Who has the shift now. */
      readonly from: string | null;
    }
  | ({ readonly kind: "off"; readonly id: string } & Days)
  | { readonly kind: "sick"; readonly id: string; readonly row: Assignment }
  | {
      readonly kind: "open";
      readonly rows: readonly Assignment[];
      readonly locked: readonly Assignment[];
    }
  | {
      readonly kind: "swap";
      readonly first: Assignment;
      readonly second: Assignment;
    };
export interface Reading {
  /** What Enter would do. Null while something is unclear. */
  readonly action: Action | null;
  /** The question, or what is missing. Empty when the action says it all. */
  readonly message: string;
  readonly choices: readonly Choice[];
  /** Offer the people who can work this shift as choices. */
  readonly rank: { readonly row: Assignment; readonly text: string } | null;
  /** Nothing here is a name, shift or day, so it may be a page. */
  readonly isOther: boolean;
  /** A word was not understood, so it may be part of a page's name. */
  readonly isUnknown: boolean;
  readonly who: string | null;
  readonly what: string | null;
  readonly when: string | null;
  /** The people and days it is about, for the board. */
  readonly people: readonly string[];
  readonly days: Days | null;
}
interface OtherSchedule {
  readonly id: string;
  readonly start_date: string;
  readonly end_date: string;
}

/** Why nothing can be changed, for a schedule that is final or archived. */
export interface ReadOnly {
  readonly text: string;
  /** A call-off can still be opened. It asks to reopen the schedule first. */
  readonly callOff: boolean;
}

const MOST_CHOICES = 8;
/** What a question has room for. Cut before the texts are written, because
 * finding the words for one shift looks at all of them. */
const shown = <T>(items: readonly T[]) => items.slice(0, MOST_CHOICES);
const verbLabel: Record<Verb, string> = {
  off: "Time off",
  sick: "Call-off",
  open: "Open the shift",
  swap: "Swap",
};

export const codeAndClock = (row: Assignment) =>
  `${positionLabel(row)} ${shiftClock(row)}`;
/** "M on Thu Jan 21 and M on Fri Jan 22", or a count when there are many. */
export function shiftList(rows: readonly Assignment[]) {
  if (rows.length <= 4) return andList(rows.map(shiftPlace));
  return `${rows.length} shifts from ${dayText(rows[0]!.schedule_date)} to ${dayText(rows.at(-1)!.schedule_date)}`;
}
/** The first of each kind, in the same order. */
function distinct<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const first = new Map<string, T>();
  for (const item of items)
    if (!first.has(keyOf(item))) first.set(keyOf(item), item);
  return [...first.values()];
}

export function resolve(
  meaning: Meaning,
  book: Book,
  others: readonly OtherSchedule[],
  readOnly: ReadOnly | null = null,
): Reading {
  const { tokens, names, calls, clock, dates } = meaning;
  const { rows } = book.roster;
  const days: Days | null =
    dates.kind === "days" ? { first: dates.first, last: dates.last } : null;
  const known = names.flatMap(({ ids }) => (ids.length === 1 ? ids : []));
  const verbs = [...new Set(meaning.verbs.map(({ verb }) => verb))];
  const [verb] = verbs;
  const hasShift = calls.length > 0 || clock !== null;
  const when = days ? typedDays(days, book) : "";
  const isOneDay = days !== null && days.first === days.last;
  const typed = (id: string) => book.person(id).typed;
  const label = (id: string) => book.person(id).label;

  /** A shift the way the board writes it, or the words as they were typed. */
  const shiftText = (() => {
    if (!hasShift) return "";
    const words = calls.map((name) => {
      const row = rows.find((r) => book.callsOf(r).code === name);
      return row ? positionLabel(row) : `${name} shift`;
    });
    if (clock)
      words.push(clock.end ? `${clock.start}–${clock.end}` : clock.start);
    return words.join(" ");
  })();

  const base = {
    action: null,
    message: "",
    choices: [],
    rank: null,
    isOther: false,
    isUnknown: false,
    who:
      names.length > 0 && known.length === names.length
        ? andList(known.map(label))
        : null,
    what: verb ? verbLabel[verb] : shiftText || null,
    when: days ? rangeText(days.first, days.last) : null,
    people: known,
    days,
  } satisfies Reading;
  const ask = (
    message: string,
    choices: readonly Choice[] = [],
    more: Partial<Reading> = {},
  ): Reading => ({
    ...base,
    message,
    choices: shown(choices),
    ...more,
  });
  const act = (action: Action, more: Partial<Reading> = {}): Reading => ({
    ...base,
    action,
    ...more,
  });
  const say = (...words: readonly string[]) => words.filter(Boolean).join(" ");
  /** The full name in place of typed words. "Hana's T4" still says who gives
   * the shift away. */
  function fullName(at: readonly number[], name: string) {
    const isGiver =
      !verb &&
      tokens[at.at(-1)!]!.possessive &&
      tokens[at[0]! - 1]?.key !== "from";
    return rewrite(tokens, at, isGiver ? `from ${name}` : name);
  }

  const fitsShift = (row: Assignment) =>
    calls.every((name) => fitsCall(row, name)) &&
    (!clock ||
      (row.shift_start_snapshot === clock.start &&
        (clock.end === null || row.shift_end_snapshot === clock.end)));
  function fitsCall(row: Assignment, name: string) {
    const { code, all } = book.callsOf(row);
    return book.codes.has(name) ? code === name : all.has(name);
  }
  const during = ({ first, last }: Days) =>
    rows.filter((r) => first <= r.schedule_date && r.schedule_date <= last);
  const holds = (id: string) => (row: Assignment) =>
    !isOpen(row) && row.assigned_employee_id === id;
  /** Today, or the day of this schedule that is closest to it. */
  const nearest =
    book.today < book.first
      ? book.first
      : book.today > book.last
        ? book.last
        : book.today;
  /** Shifts to offer when the day is missing: the coming ones, if any. */
  function coming(all: readonly Assignment[]) {
    const next = all.filter((row) => row.schedule_date >= book.today);
    return next.length > 0 ? next : all;
  }
  /** Words that find this shift again, with its time when the code is shared. */
  function shiftWords(row: Assignment) {
    const code = positionLabel(row).toLowerCase();
    const isShared = rows.some(
      (other) =>
        other.schedule_date === row.schedule_date &&
        book.callsOf(other).code === book.callsOf(row).code &&
        shiftClock(other) !== shiftClock(row),
    );
    return isShared
      ? `${code} ${row.shift_start_snapshot}-${row.shift_end_snapshot}`
      : code;
  }
  const dayOf = (row: Assignment) =>
    typedDays({ first: row.schedule_date, last: row.schedule_date }, book);
  const exampleDay = typedDays({ first: nearest, last: nearest }, book);

  function outside(): Reading | null {
    if (!days || (days.last >= book.first && days.first <= book.last))
      return null;
    const elsewhere = others.filter(
      ({ start_date, end_date }) =>
        start_date <= days.first && days.first <= end_date,
    );
    const year = days.last.slice(0, 4);
    const isOtherYear =
      year !== book.first.slice(0, 4) || year !== book.last.slice(0, 4);
    return ask(
      `${isOneDay ? "That date is" : "Those dates are"} outside ${dateSpanLabel(book.first, book.last)}.`,
      elsewhere.map(({ id, start_date, end_date }) => ({
        label: `Open ${dateSpanLabel(start_date, end_date)}`,
        scheduleId: id,
      })),
      { when: isOtherYear ? `${base.when}, ${year}` : base.when },
    );
  }
  const notActive = (id: string) =>
    book.person(id).active
      ? null
      : ask(`${label(id)} is not on the active staff list.`);
  /** Names that were taken for another word come first. */
  function whoChoices(ids: readonly string[], rest: string): Choice[] {
    return [...new Set([...meaning.alsoNames, ...ids])].map((id) => ({
      label: label(id),
      text: say(typed(id), rest),
    }));
  }
  const holders = (shifts: readonly Assignment[]) =>
    shifts.flatMap((row) =>
      isOpen(row) ? [] : (row.assigned_employee_id ?? []),
    );

  function timeOff(): Reading {
    const [id] = known;
    if (id === undefined)
      return ask(
        "Who is off?",
        whoChoices(days ? holders(during(days)) : [], say("off", when)),
      );
    if (names.length > 1)
      return ask(
        "One person at a time. Who is off?",
        known.map((one) => ({
          label: label(one),
          text: say(typed(one), "off", when),
        })),
      );
    const inactive = notActive(id);
    if (inactive) return inactive;
    if (calls.length > 0 || meaning.take)
      return ask("Time off, or only the shift?", [
        { label: "Time off", text: say(typed(id), "off", when) },
        {
          label: hasShift ? `Open ${shiftText}` : "Open the shift",
          text: say(typed(id), "open", rewriteShift(), when),
        },
      ]);
    if (clock)
      return ask("This adds whole days off. For hours, use Time off.", [
        { label: "Whole days", text: say(typed(id), "off", when) },
      ]);
    if (!days)
      return ask(
        `Add the days, for example ${exampleDay}.`,
        distinct(
          coming(rows.filter(holds(id))),
          (row) => row.schedule_date,
        ).map((row) => ({
          label: dayText(row.schedule_date),
          text: say(typed(id), "off", dayOf(row)),
        })),
      );
    return outside() ?? act({ kind: "off", id, ...days });
  }
  /** The typed shift words again. */
  const rewriteShift = () =>
    meaning.shiftAt.map((i) => tokens[i]!.raw).join(" ");

  function sick(): Reading {
    const [id] = known;
    if (names.length > 1)
      return ask(
        "One person at a time. Who called off?",
        known.map((one) => ({
          label: label(one),
          text: say(typed(one), "sick", rewriteShift(), when),
        })),
      );
    const away = outside();
    if (away) return away;
    const theirs = rows.filter(
      (row) =>
        !isOpen(row) && (id === undefined || holds(id)(row)) && fitsShift(row),
    );
    const found = days
      ? theirs.filter(
          (row) =>
            days.first <= row.schedule_date && row.schedule_date <= days.last,
        )
      : [];
    if (id === undefined) {
      const [only] = found;
      if (only && hasShift && found.length === 1)
        return act(
          { kind: "sick", id: only.assigned_employee_id!, row: only },
          {
            who: label(only.assigned_employee_id!),
            people: [only.assigned_employee_id!],
          },
        );
      const day = days ?? { first: nearest, last: nearest };
      const there = holders(during(day).filter(fitsShift));
      return ask(
        hasShift && there.length === 0
          ? `Nobody works ${shiftText} on ${rangeText(day.first, day.last)}.`
          : "Who called off?",
        whoChoices(there, say("sick", rewriteShift(), typedDays(day, book))),
      );
    }
    const choose = (shifts: readonly Assignment[]) =>
      shown(shifts).map((row) => ({
        label: `${positionLabel(row)} on ${dayText(row.schedule_date)}`,
        text: say(typed(id), "sick", shiftWords(row), dayOf(row)),
      }));
    if (!days)
      return theirs.length > 0
        ? ask("Which shift?", choose(coming(theirs)))
        : ask(`${label(id)} has no ${shiftText || "shift"} in this schedule.`);
    const [row] = found;
    if (!row)
      return ask(
        `${label(id)} has no ${shiftText || "shift"} on ${rangeText(days.first, days.last)}.`,
        book.person(id).active && !readOnly
          ? [{ label: "Add time off", text: say(typed(id), "off", when) }]
          : [],
      );
    return found.length === 1
      ? act({ kind: "sick", id, row })
      : ask("One shift at a time. Which one?", choose(found));
  }

  function openUp(): Reading {
    const [id] = known;
    if (names.length > 1)
      return ask(
        "One person at a time. Whose shift?",
        known.map((one) => ({
          label: label(one),
          text: say(typed(one), "open", rewriteShift(), when),
        })),
      );
    const away = outside();
    if (away) return away;
    const choose = (shifts: readonly Assignment[], withName = true) =>
      shown(shifts).map((row) => ({
        label: `${positionLabel(row)} on ${dayText(row.schedule_date)}${withName ? `, ${label(row.assigned_employee_id!)}` : ""}`,
        text: say(
          typed(row.assigned_employee_id!),
          "open",
          shiftWords(row),
          dayOf(row),
        ),
      }));
    const taken = rows.filter(
      (row) =>
        !isOpen(row) && (id === undefined || holds(id)(row)) && fitsShift(row),
    );
    if (!days) {
      if (id === undefined && !hasShift)
        return ask(
          `Add a name or a shift, and the day, for example ${exampleDay}.`,
          whoChoices([], "open"),
        );
      return taken.length > 0
        ? ask("Which shift?", choose(coming(taken), id === undefined))
        : ask(
            id === undefined
              ? `Nobody works ${shiftText} in this schedule.`
              : `${label(id)} has no ${shiftText || "shift"} in this schedule.`,
          );
    }
    const found = taken.filter(
      (row) =>
        days.first <= row.schedule_date && row.schedule_date <= days.last,
    );
    const on = rangeText(days.first, days.last);
    if (found.length === 0) {
      if (id !== undefined)
        return ask(`${label(id)} has no ${shiftText || "shift"} on ${on}.`);
      return ask(
        during(days).some((row) => isOpen(row) && fitsShift(row))
          ? `${shiftText || "Every shift"} on ${on} is already open.`
          : `There is no ${shiftText || "shift"} on ${on}.`,
      );
    }
    if (id === undefined && !hasShift)
      return ask("Which shift?", choose(found));
    // Two shifts on one day are only opened together when that was said.
    const perDay = new Map<string, number>();
    for (const { schedule_date } of found)
      perDay.set(schedule_date, (perDay.get(schedule_date) ?? 0) + 1);
    if (!meaning.all && [...perDay.values()].some((count) => count > 1))
      return ask(id === undefined ? "Whose shift?" : "Which shift?", [
        ...choose(found, id === undefined).slice(0, MOST_CHOICES - 1),
        {
          label: found.length === 2 ? "Both" : `All ${found.length}`,
          text: say(
            id === undefined ? "" : typed(id),
            "open all",
            rewriteShift(),
            when,
          ),
        },
      ]);
    const locked = found.filter((row) => row.locked);
    const free = found.filter((row) => !row.locked);
    if (free.length === 0) return ask(lockedText(locked));
    const people = [...new Set(holders(free))];
    return act(
      { kind: "open", rows: free, locked },
      { who: andList(people.map(label)), people },
    );
  }
  const lockedText = (shifts: readonly Assignment[]) =>
    `${shiftList(shifts)} ${shifts.length === 1 ? "is locked. Unlock it" : "are locked. Unlock them"} first.`;

  function swap(): Reading {
    const [one, two] = known;
    if (one === undefined)
      return ask(
        `Add two names and the day, for example ${exampleDay}.`,
        whoChoices([], say("swap", when)),
      );
    if (known.length > 2) return ask("Two people can swap. Take a name out.");
    const away = outside();
    if (away) return away;
    const mine = rows.filter((row) => holds(one)(row));
    const swapText = (other: string, day: string) =>
      say("swap", typed(one), other, day);
    if (two === undefined) {
      if (!isOneDay)
        return ask(
          "Which day?",
          distinct(
            coming(days ? during(days).filter(holds(one)) : mine),
            (row) => row.schedule_date,
          ).map((row) => ({
            label: dayText(row.schedule_date),
            text: swapText("", dayOf(row)),
          })),
        );
      const there = during(days).filter(
        (row) => !isOpen(row) && !row.locked && !holds(one)(row),
      );
      return ask(
        `Who swaps with ${label(one)}?`,
        [...new Set(holders(there))].map((other) => ({
          label: label(other),
          text: swapText(`with ${typed(other)}`, when),
        })),
      );
    }
    if (one === two) return ask("Add a second person to swap with.");
    if (!isOneDay) {
      const both = distinct(
        coming(days ? during(days).filter(holds(one)) : mine),
        (row) => row.schedule_date,
      ).filter((row) =>
        rows.some(
          (other) =>
            other.schedule_date === row.schedule_date && holds(two)(other),
        ),
      );
      return both.length > 0
        ? ask(
            "Swap on which day?",
            both.map((row) => ({
              label: dayText(row.schedule_date),
              text: swapText(`with ${typed(two)}`, dayOf(row)),
            })),
          )
        : ask(
            `${label(one)} and ${label(two)} have no day in common${days ? " then" : " in this schedule"}.`,
          );
    }
    const isNamed = (row: Assignment) =>
      calls.some((name) => fitsCall(row, name)) ||
      (clock !== null && row.shift_start_snapshot === clock.start);
    const pair = [one, two];
    const theirs = pair.map((id) => during(days).filter(holds(id)));
    // A choice writes the shift right after its person's name.
    const { shiftAt } = meaning;
    const after = names.map(({ at }) => {
      const words: string[] = [];
      for (let i = at.at(-1)! + 1; shiftAt.includes(i); i++)
        words.push(tokens[i]!.key);
      return words;
    });
    const picked = theirs.map((all, n) =>
      all.filter(
        (row) => keysOf(shiftWords(row)).join(" ") === after[n]!.join(" "),
      ),
    );
    // Typed words can also stand before a name, or beside the person who gets
    // the shift. Unless each one fits the name before it, they count for both.
    const isPlaced =
      after.flat().length === shiftAt.length &&
      after.every((words, n) => words.length === 0 || picked[n]!.length > 0);
    const left = theirs.map((all, n) => {
      const named = isPlaced ? picked[n]! : all.filter(isNamed);
      return named.length > 0 ? named : all;
    });
    /** Says again which of several shifts it is, once that is clear. */
    const settled = (n: number) =>
      theirs[n]!.length > 1 && left[n]!.length === 1
        ? shiftWords(left[n]![0]!)
        : "";
    const chosen: Assignment[] = [];
    for (const [n, id] of pair.entries()) {
      const [row] = left[n]!;
      if (!row) return ask(`${label(id)} has no shift on ${base.when}.`);
      if (left[n]!.length > 1)
        return ask(
          `Which shift of ${label(id)}?`,
          left[n]!.map((shift) => ({
            label: codeAndClock(shift),
            text: say(
              "swap",
              ...pair.flatMap((other, m) => [
                typed(other),
                m === n ? shiftWords(shift) : settled(m),
              ]),
              when,
            ),
          })),
        );
      chosen.push(row);
    }
    const missing = calls.filter(
      (name) => !chosen.some((row) => fitsCall(row, name)),
    );
    if (
      missing.length > 0 ||
      (clock && !chosen.some((row) => row.shift_start_snapshot === clock.start))
    )
      return ask(
        `Neither ${orList([label(one), label(two)])} has ${shiftText} on ${base.when}.`,
      );
    const locked = chosen.filter((row) => row.locked);
    if (locked.length > 0) return ask(lockedText(locked));
    const [first, second] = chosen;
    if (codeAndClock(first!) === codeAndClock(second!))
      return ask(
        `Both work ${codeAndClock(first!)} that day. A swap changes nothing.`,
      );
    return act({ kind: "swap", first: first!, second: second! });
  }

  /** One person, or nobody yet, for one shift on one day. */
  function assign(id: string | null, source: string | null): Reading {
    const who = id === null ? "" : typed(id);
    const inactive = id === null ? null : notActive(id);
    if (inactive) return inactive;
    const from = source === null ? "" : `from ${typed(source)}`;
    const all = rows.filter(fitsShift);
    const offerDays = (shifts: readonly Assignment[]) => {
      const free = shifts.filter(isOpen);
      return distinct(
        coming(free.length > 0 && source === null ? free : shifts),
        (row) => row.schedule_date,
      ).map((row) => ({
        label: `${dayText(row.schedule_date)}${isOpen(row) ? ", open" : ""}`,
        text: say(who, rewriteShift(), dayOf(row), from),
      }));
    };
    const mine = source === null ? all : all.filter(holds(source));
    if (!days)
      return all.length > 0
        ? ask(`Add the day, for example ${exampleDay}.`, offerDays(mine))
        : ask(`There is no ${shiftText} in this schedule.`);
    const away = outside();
    if (away) return away;
    const there = during(days).filter(fitsShift);
    if (there.length === 0) {
      const free = during(days).filter(isOpen);
      return ask(
        `There is no ${shiftText} on ${base.when}.`,
        shown(free).map((row) => ({
          label: `${positionLabel(row)} on ${dayText(row.schedule_date)}, open`,
          text: say(who, shiftWords(row), dayOf(row)),
        })),
      );
    }
    if (!isOneDay)
      return ask("One shift at a time. Which day?", offerDays(there));
    if (id !== null && there.some(holds(id)))
      return ask(`${label(id)} already has ${shiftText} that day.`);
    const open = source === null ? there.filter(isOpen) : [];
    const left =
      open.length > 0
        ? open
        : source === null
          ? there
          : there.filter(holds(source));
    if (left.length === 0)
      return ask(`${label(source!)} has no ${shiftText} on ${base.when}.`);
    const free = left.filter((row) => !row.locked);
    if (free.length === 0) return ask(lockedText(left.slice(0, 1)));
    const kinds = distinct(
      free,
      (row) => `${book.callsOf(row).code} ${shiftClock(row)}`,
    );
    if (kinds.length > 1)
      return ask(
        "Which shift?",
        kinds.map((row) => ({
          label: codeAndClock(row),
          text: say(who, shiftWords(row), when, from),
        })),
      );
    if (open.length === 0 && free.length > 1)
      return ask(
        `Whose ${shiftText}?`,
        shown(free).map((row) => ({
          label: label(row.assigned_employee_id!),
          text: say(
            who,
            shiftWords(row),
            when,
            `from ${typed(row.assigned_employee_id!)}`,
          ),
        })),
      );
    const row = free[0]!;
    const holder = isOpen(row) ? null : row.assigned_employee_id;
    if (id === null)
      return ask(
        holder === null
          ? `Who works ${shiftPlace(row)}?`
          : `${label(holder)} has ${shiftPlace(row)}. Who takes it?`,
        whoChoices([], say(shiftWords(row), when, from)),
        {
          rank: { row, text: say(shiftWords(row), when, from) },
          what: codeAndClock(row),
        },
      );
    return act(
      { kind: "assign", id, row, from: holder },
      { what: codeAndClock(row) },
    );
  }

  function noVerb(): Reading {
    const from = names.filter(({ role }) => role === "from");
    if (names.length === 2 && hasShift && from.length === 1) {
      const source = from[0]!.ids[0]!;
      const target = known.find((id) => id !== source);
      if (target !== undefined) return assign(target, source);
    }
    if (names.length > 1) {
      const [one, two] = known;
      if (names.length > 2)
        return ask(
          "One person at a time. Who is it about?",
          names.map(({ ids: [id], role }) => ({
            label: label(id!),
            text: say(
              role === "from" ? "from" : "",
              typed(id!),
              rewriteShift(),
              when,
            ),
          })),
        );
      return ask(`${label(one!)} and ${label(two!)}: what should happen?`, [
        {
          label: "Swap their shifts",
          text: say("swap", typed(one!), "with", typed(two!), when),
        },
        ...(hasShift
          ? [
              [one!, two!],
              [two!, one!],
            ].map(([id, other]) => ({
              label: `${label(id!)} takes ${shiftText}`,
              text: say(
                typed(id!),
                rewriteShift(),
                when,
                `from ${typed(other!)}`,
              ),
            }))
          : known.map((id) => ({
              label: `Only ${label(id)}`,
              text: say(typed(id), when),
            }))),
      ]);
    }
    const [id] = known;
    if (hasShift) {
      // "Hana's T4 on Jan 9" still needs the person who gets it.
      const isSource = from.length === 1;
      return assign(isSource ? null : (id ?? null), isSource ? id! : null);
    }
    if (id === undefined)
      return days
        ? (outside() ?? act({ kind: "go", date: laterOf(days.first) }))
        : ask("Try a name, a shift and a day.", [], { isOther: true });
    if (!days) return act({ kind: "person", id });
    const away = outside();
    if (away) return away;
    const inDays = during(days);
    const theirs = inDays.filter(holds(id));
    const person = book.person(id);
    return ask(`What changes for ${person.label} on ${base.when}?`, [
      ...(person.active
        ? [{ label: "Time off", text: say(typed(id), "off", when) }]
        : []),
      ...shown(theirs).map((row) => ({
        label: `Open ${shiftPlace(row)}`,
        text: say(typed(id), "open", shiftWords(row), dayOf(row)),
      })),
      ...(person.active
        ? shown(
            distinct(
              inDays.filter((row) => isOpen(row) && !row.locked),
              (row) => row.schedule_date + codeAndClock(row),
            ),
          ).map((row) => ({
            label: `Work ${shiftPlace(row)}`,
            text: say(typed(id), shiftWords(row), dayOf(row)),
          }))
        : []),
      ...shown(theirs).map((row) => ({
        label: `Called off ${shiftPlace(row)}`,
        text: say(typed(id), "sick", shiftWords(row), dayOf(row)),
      })),
    ]);
  }
  const needsDay = (month: string) =>
    `Write the day after “${month}”, for example “${month} 3”.`;
  const laterOf = (date: string) => (date < book.first ? book.first : date);
  const isChange =
    verbs.some((one) => one !== "sick" || !readOnly?.callOff) ||
    hasShift ||
    names.length > 1 ||
    (names.length === 1 && days !== null);
  /** Shows what it is about, and says why it stays as it is. */
  function onlyLook(reason: string): Reading {
    const [id] = known;
    const what = { message: reason };
    if (days)
      return outside() ?? act({ kind: "go", date: laterOf(days.first) }, what);
    return id === undefined ? ask(reason) : act({ kind: "person", id }, what);
  }

  function read(): Reading {
    const unclear = names.find(({ ids }) => ids.length > 1);
    if (unclear) {
      const { at, ids } = unclear;
      const words = at.map((i) => tokens[i]!.raw).join(" ");
      return ask(
        `${countWord(ids.length)} people match “${words}”. ${ids.length > MOST_CHOICES ? "Type more of the name." : "Which one?"}`,
        ids.map((id) => ({
          label: label(id),
          text: fullName(at, typed(id)),
        })),
        { people: [...known, ...ids] },
      );
    }
    if (meaning.monthAt !== null)
      return ask(needsDay(tokens[meaning.monthAt]!.raw));
    if (dates.kind === "problem") return ask(dates.message);
    if (dates.kind === "ask")
      return ask(
        dates.question,
        dates.choices.map((choice) => ({
          label: rangeText(choice.first, choice.last),
          text: rewrite(tokens, dates.at, typedDays(choice, book)),
        })),
      );
    if (readOnly && isChange && !(verb === "sick" && readOnly.callOff))
      return onlyLook(readOnly.text);
    if (verbs.length > 1)
      return ask(
        "That asks for two things. Which one?",
        verbs.map((one) => ({
          label: verbLabel[one],
          text: rewrite(
            tokens,
            meaning.verbs.flatMap(({ verb: other, at }) =>
              other === one ? [] : at,
            ),
            "",
          ),
        })),
        { what: null },
      );
    if (!verb) return noVerb();
    switch (verb) {
      case "off":
        return timeOff();
      case "sick":
        return sick();
      case "open":
        return openUp();
      case "swap":
        return swap();
    }
  }

  const isAnything =
    names.length > 0 ||
    verbs.length > 0 ||
    hasShift ||
    dates.kind !== "none" ||
    meaning.monthAt !== null;
  const { unknown } = meaning;
  const [strange] = unknown;
  if (strange) {
    const words = unknown.map(({ raw }) => `“${raw}”`);
    const isOne = words.length === 1;
    return ask(
      `${andList(words)} ${isOne ? "is not a name, shift or day" : "are not names, shifts or days"} here.${strange.near.length > 0 ? " Did you mean:" : ""}`,
      strange.near.map((near) => ({
        label: near.label,
        text: book.people.some((person) => person.typed === near.typed)
          ? fullName([strange.at], near.typed)
          : rewrite(tokens, [strange.at], near.typed),
      })),
      { isOther: !isAnything, isUnknown: true },
    );
  }
  const reading = read();
  return meaning.unfinished
    ? {
        ...reading,
        action: null,
        message: isAnything ? "Keep typing." : reading.message,
        choices: [],
        rank: null,
      }
    : reading;
}
