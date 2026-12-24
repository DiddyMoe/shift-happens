import { positionLabel, type AssignmentIndex } from "../lib/board";
import type { Assignment } from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { staffNameKey } from "../lib/staffLabels";
import { timeOfDayOf } from "../lib/timeOfDay";
import {
  DATE_WORDS,
  readDateItems,
  readDates,
  WEEKDAY_WORDS,
  type DateReading,
  type Span,
} from "./dates";
import { isNear, keysOf, MONTH_WORDS, tokenize, type Token } from "./words";

/**
 * Cuts a typed line into who, what and when. It only says what the words can
 * mean. `resolve.ts` compares that with the shifts and decides.
 */

export interface Person {
  readonly id: string;
  /** The name on the board, different for everyone. */
  readonly label: string;
  /** What to call them in a sentence. */
  readonly short: string;
  /** Text that can only mean this person, for the choices to write. */
  readonly typed: string;
  /** Every word they can be found by. */
  readonly words: readonly string[];
  /** On the active staff list, so they can get a shift or time off. */
  readonly active: boolean;
}

export type Verb = "off" | "sick" | "open" | "swap";

interface Phrases<T> {
  /** Longest first, by their first word. */
  readonly byWord: ReadonlyMap<string, readonly Phrase<T>[]>;
}
interface Phrase<T> {
  readonly words: readonly string[];
  readonly value: T;
}

interface Calls {
  readonly code: string;
  readonly all: ReadonlySet<string>;
}
/** The names, shifts and days of the open schedule. */
export interface Book extends Span {
  readonly people: readonly Person[];
  readonly person: (id: string) => Person;
  readonly roster: AssignmentIndex;
  /** The code on the card, and everything else the shift can be called. */
  readonly callsOf: (row: Assignment) => Calls;
  /** Every code on the board. A code never means anything wider. */
  readonly codes: ReadonlySet<string>;
  readonly labels: ReadonlyMap<string, string>;
  readonly names: Phrases<readonly string[]>;
  readonly shifts: Phrases<string>;
  /** Every word that means something, to tell a slip from an unknown word. */
  readonly vocabulary: readonly string[];
}

function phraseList<T>(entries: Iterable<readonly [string, T]>): Phrases<T> {
  const byWord = new Map<string, Phrase<T>[]>();
  for (const [text, value] of entries) {
    const words = text.split(" ");
    const [first] = words;
    if (!first) continue;
    const list = byWord.get(first);
    if (list) list.push({ words, value });
    else byWord.set(first, [{ words, value }]);
  }
  for (const list of byWord.values())
    list.sort((a, b) => b.words.length - a.words.length);
  return { byWord };
}
/** Whether these words, without dashes, are one whole phrase. */
const hasPhrase = ({ byWord }: Phrases<unknown>, text: string) =>
  byWord
    .get(text.split(" ")[0]!)
    ?.some(({ words }) => words.filter((w) => w !== "-").join(" ") === text) ??
  false;
/** The longer phrases with this word in them, the first for each meaning. */
function phrasesWith<T>({ byWord }: Phrases<T>, word: string) {
  const found = new Map<T, string>();
  for (const { words, value } of [...byWord.values()].flat())
    if (words.length > 1 && words.includes(word) && !found.has(value))
      found.set(value, words.join(" ").replaceAll(" - ", "-"));
  return [...found.values()];
}

const VERBS: Readonly<Record<Verb, readonly string[]>> = {
  off: [
    "off",
    "pto",
    "vacation",
    "vac",
    "leave",
    "time off",
    "day off",
    "days off",
    "timeoff",
  ],
  sick: [
    "sick",
    "ill",
    "off sick",
    "out sick",
    "sick leave",
    "sick day",
    "call off",
    "calls off",
    "called off",
    "calling off",
    "call out",
    "calls out",
    "called out",
    "calling out",
    "called in sick",
    "calling in sick",
    "call in sick",
    "calloff",
    "callout",
  ],
  open: ["open", "mark open", "mark as open", "remove", "unassign"],
  swap: ["swap", "swaps", "trade", "trades", "switch", "switches"],
};
type Small = Verb | "skip" | "all";
/** Words that add nothing, and the ones that say what to do. */
const SMALL_WORDS = phraseList<Small>([
  ...Object.entries(VERBS).flatMap(([verb, texts]) =>
    texts.map((text) => [text, verb as Verb] as const),
  ),
  ...["all", "both"].map((text) => [text, "all"] as const),
  ...[
    "a",
    "an",
    "the",
    "on",
    "for",
    "to",
    "with",
    "and",
    "&",
    "from",
    "of",
    "at",
    "in",
    "is",
    "please",
    "shift",
    "shifts",
    "open shift",
    "open shifts",
    "all day",
    "full day",
    "whole day",
    "assign",
    "give",
    "put",
    "add",
    "get",
    "gets",
    "work",
    "works",
    "take",
    "takes",
    "cover",
    "covers",
    "find",
    "show",
    "go",
  ].map((text) => [text, "skip"] as const),
]);

const TIME_WORDS = {
  day: ["day"],
  evening: ["evening", "eve"],
  night: ["night"],
} as const;

function callsFor(row: Assignment): Calls {
  const { position_name_snapshot: name } = row;
  const all = new Set(
    [
      positionLabel(row),
      name,
      // "Midnight / Night Shift" answers to either half.
      ...name.split(/[/&]/u),
      row.shift_name_snapshot,
      row.shift_display_snapshot ?? "",
      ...TIME_WORDS[timeOfDayOf(row)],
    ]
      .map((text) => keysOf(text).join(" "))
      .filter(Boolean),
  );
  return { code: keysOf(positionLabel(row)).join(" "), all };
}

export function buildBook(roster: AssignmentIndex, span: Span): Book {
  const people = Array.from(roster.employeeNames, ([id, label]) => {
    const employee = roster.employeesById.get(id);
    const full = employee
      ? `${employee.first_name} ${employee.last_name}`.trim()
      : label;
    const words = keysOf(label);
    // The name on file adds the words that the label leaves out.
    for (const word of new Set(keysOf(full))) {
      const missing =
        keysOf(full).filter((w) => w === word).length -
        words.filter((w) => w === word).length;
      for (let i = 0; i < missing; i++) words.push(word);
    }
    return { id, label, full, words, active: employee !== undefined };
  });
  const byName = new Map<string, Set<string>>();
  for (const { id, label, full } of people)
    for (const name of [label, full]) {
      const key = keysOf(name).join(" ");
      byName.set(key, (byName.get(key) ?? new Set()).add(id));
    }
  const short = shortNames(
    people.map(({ id, label }) => ({ id, display_name: label })),
  );
  const known = new Map<string, Person>(
    people.map(({ id, label, full, words, active }) => {
      const typed = [label, full].find((name) => {
        const keys = keysOf(name);
        return keys.length > 1 && byName.get(keys.join(" "))?.size === 1;
      });
      return [
        id,
        {
          id,
          label,
          short: short.get(id) ?? label,
          typed: typed ?? `"${label}"`,
          words,
          active,
        },
      ];
    }),
  );
  const calls = new Map<string, Calls>();
  const callsOf = (row: Assignment) => {
    const key = [
      row.position_seed_key_snapshot,
      row.position_name_snapshot,
      row.position_display_snapshot,
      row.shift_name_snapshot,
      row.shift_display_snapshot,
      timeOfDayOf(row),
    ].join("\n");
    let found = calls.get(key);
    if (!found) calls.set(key, (found = callsFor(row)));
    return found;
  };
  const rowCalls = new Set(roster.rows.map(callsOf));
  const shiftNames = new Set([...rowCalls].flatMap(({ all }) => [...all]));
  return {
    ...span,
    roster,
    people: [...known.values()],
    person: (id) =>
      known.get(id) ?? {
        id,
        label: "This person",
        short: "This person",
        typed: "",
        words: [],
        active: false,
      },
    callsOf,
    codes: new Set(Array.from(rowCalls, ({ code }) => code)),
    labels: new Map(people.map(({ id, label }) => [staffNameKey(label), id])),
    names: phraseList(
      Array.from(byName, ([name, ids]) => [name, [...ids]] as const).filter(
        ([name]) => name.includes(" "),
      ),
    ),
    shifts: phraseList([...shiftNames].map((name) => [name, name] as const)),
    vocabulary: [
      ...new Set(
        [
          ...[...SMALL_WORDS.byWord.values()].flatMap((list) =>
            list.flatMap(({ words }) => words),
          ),
          ...[...shiftNames].flatMap((name) => name.split(" ")),
          ...DATE_WORDS,
        ].filter((word) => /\p{L}/u.test(word)),
      ),
    ],
  };
}

interface NameGroup {
  readonly at: readonly number[];
  /** Everyone the words fit. More than one always has to be asked about. */
  readonly ids: readonly string[];
  /** "from Hana" and "Hana's" say who gives the shift away. */
  readonly role: "from" | "to" | null;
}
export interface Unknown {
  readonly at: number;
  readonly raw: string;
  readonly near: readonly {
    readonly label: string;
    readonly typed: string;
  }[];
}
export interface Meaning {
  readonly tokens: readonly Token[];
  readonly names: readonly NameGroup[];
  readonly verbs: readonly { verb: Verb; at: readonly number[] }[];
  /** What the shift is called. Every word has to fit it. */
  readonly calls: readonly string[];
  readonly clock: {
    readonly start: string;
    readonly end: string | null;
  } | null;
  readonly shiftAt: readonly number[];
  readonly dates: DateReading;
  readonly unknown: readonly Unknown[];
  /** The last word can still become something. */
  readonly unfinished: boolean;
  /** A month without its day. */
  readonly monthAt: number | null;
  readonly all: boolean;
  /** "take Ben off" can mean a day off or one shift. */
  readonly take: boolean;
  /** Used-up words that are also somebody's name, like "May". */
  readonly alsoNames: readonly string[];
}

const canBeInitial = (key: string) => /^\p{L}$/u.test(key);

function clockOf(key: string | null) {
  const [, hour = "", minute = ""] =
    /^(\d{1,2}):?(\d{2})$/.exec(key ?? "") ?? [];
  if (!minute || (key!.length < 4 && !key!.includes(":"))) return null;
  return Number(hour) < 24 && Number(minute) < 60
    ? hour.padStart(2, "0") + minute
    : null;
}

/** Whether each typed word can stand for a different word of the name. */
function fits(
  words: readonly string[],
  typed: readonly { readonly key: string; readonly whole: boolean }[],
  used: ReadonlySet<number> = new Set(),
): boolean {
  const [word, ...rest] = typed;
  if (!word) return true;
  return words.some(
    (name, i) =>
      !used.has(i) &&
      (name === word.key || (!word.whole && name.startsWith(word.key))) &&
      fits(words, rest, new Set([...used, i])),
  );
}

export function parse(text: string, book: Book): Meaning {
  const tokens = tokenize(text);
  const used = new Set<number>();
  const keyAt = (i: number) => (used.has(i) ? null : (tokens[i]?.key ?? null));
  const range = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => from + i);

  /** The end of a phrase that starts here. Dashes between words don't count. */
  function matchAt(i: number, words: readonly string[]) {
    let at = i;
    for (const [n, word] of words.entries()) {
      if (n > 0) while (word !== "-" && keyAt(at) === "-") at++;
      if (keyAt(at) !== word) return null;
      at++;
    }
    return at;
  }
  function phraseAt<T>({ byWord }: Phrases<T>, i: number) {
    for (const { words, value } of byWord.get(keyAt(i) ?? "") ?? []) {
      const end = matchAt(i, words);
      if (end !== null) return { value, end };
    }
    return null;
  }

  const groups: { at: number[]; ids: readonly string[] }[] = [];
  function addGroup(at: number[], ids: readonly string[]) {
    groups.push({ at, ids });
    for (const i of at) used.add(i);
  }
  // Quoted names come from a choice, and whole names leave nothing open.
  for (let i = 0; i < tokens.length; i++) {
    const { quote } = tokens[i]!;
    if (quote === null || used.has(i)) continue;
    let end = i + 1;
    while (tokens[end]?.quote === quote) end++;
    const id = book.labels.get(staffNameKey(quote));
    if (id) addGroup(range(i, end), [id]);
  }
  for (let i = 0; i < tokens.length; i++) {
    const name = phraseAt(book.names, i);
    if (name) addGroup(range(i, name.end), name.value);
  }

  const nameWords = new Set(book.people.flatMap(({ words }) => words));
  const isShift = (key: string) => hasPhrase(book.shifts, key);
  const readItems = (hidden: readonly number[]) =>
    readDateItems(
      (i) => (hidden.includes(i) ? null : keyAt(i)),
      tokens.length,
      book,
      {
        isPerson: (key) => nameWords.has(key),
        isShift,
        isClock: (key) =>
          book.roster.rows.some(
            (row) =>
              row.shift_start_snapshot === key ||
              row.shift_end_snapshot === key,
          ),
      },
    );
  let items = readItems([]);
  const inDate = (i: number, other = i) =>
    items.some(({ at }) => at.includes(i) && at.includes(other));
  const isWeekday = (i: number) => WEEKDAY_WORDS.has(keyAt(i) ?? "");
  // The 2 of a "Tech 2" and all of a "3-11" can be read as days too.
  const unsure: { readonly name: string; readonly at: readonly number[] }[] =
    [];
  for (let i = 0; i < tokens.length; i++) {
    const shift = phraseAt(book.shifts, i);
    if (!shift || shift.end === i + 1) continue;
    const at = range(i, shift.end);
    // "jan 3-11" is a date that starts before it. "fri 3-11" can be Friday.
    if (at.some((n) => inDate(n)) && (!inDate(i - 1, i) || isWeekday(i - 1)))
      unsure.push({ name: shift.value, at });
    i = shift.end - 1;
  }
  if (unsure.length > 0) {
    const hasOther = readItems(unsure.flatMap(({ at }) => at)).length > 0;
    const isTheShift = ({ name, at }: (typeof unsure)[number]) => {
      const rest = at
        .filter((i) => !inDate(i) && keyAt(i) !== "-")
        .map(keyAt)
        .join(" ");
      if (rest && !isShift(rest)) return true;
      // With a Tech beside the Tech 2, "tech 2 jan" and "tech 2-5 jan" are
      // days of the Tech. As the shift they would leave "jan" or "-" behind.
      const beside = readItems(at).flatMap((item) => item.at);
      const isWhole = items
        .flatMap((item) => item.at)
        .every((i) => at.includes(i) || beside.includes(i));
      if (!isWhole) return false;
      // "wednesday t2" is the T2 on that day, also when a shift has that name.
      // A choice for a position with such a name always adds another day.
      if (at.some(isWeekday)) return hasOther && book.codes.has(name);
      return hasOther || !inDate(at[0]!);
    };
    const shifts = unsure.filter(isTheShift);
    items = readItems(shifts.flatMap(({ at }) => at));
  }
  // A shift called "5" beside a date is the shift.
  if (items.length > 1)
    items = items.filter(
      ({ start, end, at }) =>
        end !== null ||
        start.day === undefined ||
        start.month !== undefined ||
        start.weekday !== undefined ||
        !isShift(tokens[at[0]!]!.key),
    );
  const dateAt = items.flatMap(({ at }) => at);
  for (const i of dateAt) used.add(i);

  const verbs: { verb: Verb; at: readonly number[] }[] = [];
  const calls: { name: string; at: readonly number[] }[] = [];
  const clockAt: number[] = [];
  let clock: Meaning["clock"] = null;
  let all = false;
  const reserved = new Set<number>();
  for (let i = 0; i < tokens.length; i++) {
    if (used.has(i) || reserved.has(i)) continue;
    // "mark open" can be about somebody called Mark.
    const isMark = keyAt(i) === "mark";
    const isPerson = isMark && nameWords.has("mark");
    const small = isPerson ? null : phraseAt(SMALL_WORDS, i);
    // "mark T1 Jan 5 open": "open" says it all.
    if (isMark && !isPerson && !small && tokens.some((t) => t.key === "open"))
      reserved.add(i);
    const shift = phraseAt(book.shifts, i);
    // "day off" is longer than the day shift, "night shift" than "night".
    const start = clockOf(keyAt(i));
    if (shift && (!small || shift.end >= small.end)) {
      const at = range(i, shift.end);
      calls.push({ name: shift.value, at });
      for (const n of at) reserved.add(n);
    } else if (small) {
      const at = range(i, small.end);
      if (small.value === "all") all = true;
      else if (small.value !== "skip") verbs.push({ verb: small.value, at });
      for (const n of at) reserved.add(n);
    } else if (start !== null) {
      const end = keyAt(i + 1) === "-" ? clockOf(keyAt(i + 2)) : null;
      const at = range(i, end === null ? i + 1 : i + 3);
      clock = { start, end };
      clockAt.push(...at);
      for (const n of at) reserved.add(n);
    }
  }

  const everyone = book.people;
  const fitting = (at: readonly number[], among: readonly string[] | null) => {
    const typed = at.map((i) => ({
      key: tokens[i]!.key,
      whole: reserved.has(i) || tokens[i]!.key.startsWith("#"),
    }));
    const ids: string[] = [];
    for (const { id, words } of everyone)
      if ((!among || among.includes(id)) && fits(words, typed)) ids.push(id);
    return ids;
  };
  const isFree = (i: number) =>
    i < tokens.length && !used.has(i) && tokens[i]!.key !== "-";
  /** The next word that can belong to the same name, over a dash in it. */
  const nextWord = (i: number) =>
    keyAt(i + 1) === "-" && tokens[i + 1]!.glued ? i + 2 : i + 1;
  for (let i = 0; i < tokens.length; i++) {
    if (!isFree(i) || reserved.has(i) || tokens[i]!.key.startsWith("#"))
      continue;
    const isInitial = canBeInitial(tokens[i]!.key);
    let at = [i];
    let ids = fitting(at, null);
    if (ids.length === 0) continue;
    for (let next = nextWord(i); isFree(next); next = nextWord(next)) {
      const more = fitting([...at, next], ids);
      if (more.length === 0) break;
      at = [...at, next];
      ids = more;
    }
    // One letter fits too many names to stand alone.
    if (isInitial && at.length === 1) continue;
    addGroup(range(at[0]!, at.at(-1)! + 1), ids);
  }
  const isName = (i: number) => groups.some(({ at }) => at.includes(i));

  const names = groups
    .sort((a, b) => a.at[0]! - b.at[0]!)
    .map(({ at, ids }): NameGroup => {
      const before = tokens[at[0]! - 1]?.key;
      return {
        at,
        ids,
        role:
          before === "from" || tokens[at.at(-1)!]!.possessive
            ? "from"
            : before === "to"
              ? "to"
              : null,
      };
    });

  const rest = tokens.flatMap(({ key }, i) =>
    used.has(i) || reserved.has(i) || key === "-" ? [] : [i],
  );
  const monthAt = rest.find((i) => MONTH_WORDS.has(tokens[i]!.key)) ?? null;
  const lastWord = tokens.length - 1;
  const isTyping = /[^\s,;·.!?]$/u.test(text);
  const begins = (key: string) =>
    /^\d{1,2}\/$|^\d{3}$/.test(key) ||
    book.vocabulary.some((word) => word.startsWith(key)) ||
    (canBeInitial(key) &&
      book.people.some(({ words }) => fits(words, [{ key, whole: false }])));
  const unfinished =
    isTyping &&
    rest.includes(lastWord) &&
    lastWord !== monthAt &&
    begins(tokens[lastWord]!.key);
  const unknown = rest
    .filter((i) => i !== monthAt && !(unfinished && i === lastWord))
    .map((at): Unknown => {
      const { raw, key } = tokens[at]!;
      const near = [
        ...[
          ...phrasesWith(SMALL_WORDS, key),
          ...phrasesWith(book.shifts, key),
        ].map((phrase) => ({ label: phrase, typed: phrase })),
        ...book.people
          .filter(({ words }) =>
            words.some((word) =>
              canBeInitial(key) ? word.startsWith(key) : isNear(key, word),
            ),
          )
          .map(({ label, typed }) => ({ label, typed })),
        ...book.vocabulary
          .filter(
            (word) => word !== key && word.length > 2 && isNear(key, word),
          )
          .map((word) => ({ label: word, typed: word })),
      ];
      return { at, raw, near: near.slice(0, 4) };
    });

  // Whoever is missing may have been taken for a month, a shift or a word.
  const taken = [...dateAt, ...reserved].filter((i) => !isName(i));
  const alsoNames = book.people
    .filter(({ words }) =>
      taken.some(
        (i) => /\p{L}/u.test(tokens[i]!.key) && words.includes(tokens[i]!.key),
      ),
    )
    .map(({ id }) => id);

  const keep = (at: readonly number[]) => at.every((i) => !isName(i));
  const shiftNames = calls.filter(({ at }) => keep(at));
  return {
    tokens,
    names,
    verbs: verbs.filter(({ at }) => keep(at)),
    calls: shiftNames.map(({ name }) => name),
    clock,
    shiftAt: [...shiftNames.flatMap(({ at }) => at), ...clockAt],
    dates: readDates(items, book),
    unknown,
    unfinished,
    monthAt,
    all,
    take: tokens.some(({ key }, i) => key === "take" && reserved.has(i)),
    alsoNames,
  };
}
