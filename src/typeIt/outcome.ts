import {
  andList,
  countWord,
  dayText,
  daysBetween,
  rangeText,
} from "../inbox/words";
import { isOpen, positionLabel } from "../lib/board";
import {
  hoursChange,
  whyNot,
  type RankedCandidate,
} from "../lib/candidateRanking";
import { moveDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import { capitalize, plural } from "../lib/text";
import { shiftPlace } from "../schedule/editSentence";
import { typedDays, type Days } from "./dates";
import type { Book } from "./parse";
import {
  codeAndClock,
  shiftList,
  type Action,
  type Choice,
  type Reading,
} from "./resolve";
import type { ChangeCheck, TimeOffCheck } from "./useChangeCheck";

/** What the bar says and offers for a typed line. */
export interface Outcome {
  /** One or two sentences about the result, or the question. */
  readonly text: string;
  readonly choices: readonly Choice[];
  /** The main button, or null when there is nothing to do yet. */
  readonly button: string | null;
  /** False while the rules are still being read. */
  readonly isReady: boolean;
  /** Enter does it. A double shift needs its button instead. */
  readonly byEnter: boolean;
  readonly tone: "plain" | "caution" | "off";
}

/** One row of choices. The board marks everyone who can work it. */
const MOST_PEOPLE = 6;
const sentence = (text: string) => `${capitalize(text)}.`;
const join = (...parts: readonly (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join(" ");

/** The days in a row that nobody entered yet, in ranges. */
function daysLeft(days: Days, taken: readonly Days[]): readonly Days[] {
  const left: { first: string; last: string }[] = [];
  const length = daysBetween(days.first, days.last);
  for (let i = 0; i <= length; i++) {
    const date = moveDate(days.first, i);
    if (taken.some(({ first, last }) => first <= date && date <= last))
      continue;
    const run = left.at(-1);
    if (run && moveDate(run.last, 1) === date) run.last = date;
    else left.push({ first: date, last: date });
  }
  return left;
}
const entryDays = (entries: TimeOffCheck["approved"]): readonly Days[] =>
  entries.map(({ start_date, end_date }) => ({
    first: start_date,
    last: end_date,
  }));

/** The request for exactly these days, which is approved instead of adding a
 * second entry beside it. */
export const sameRequest = (check: TimeOffCheck, { first, last }: Days) =>
  check.requested.find(
    (entry) => entry.start_date === first && entry.end_date === last,
  ) ?? null;

function timeOffOutcome(
  action: Extract<Action, { kind: "off" }>,
  check: TimeOffCheck,
  book: Book,
): Outcome {
  const { label, short, typed } = book.person(action.id);
  const { opens, locked, elsewhere, approved } = check;
  const days = rangeText(action.first, action.last);
  const question = {
    button: null,
    isReady: false,
    byEnter: false,
    tone: "caution",
  } as const;
  if (approved.length > 0) {
    const left = daysLeft(action, entryDays(approved));
    if (left.length > 0)
      return {
        ...question,
        text: `${label} already has part of that off. Add the rest?`,
        choices: left.map((run) => ({
          label: rangeText(run.first, run.last),
          text: `${typed} off ${typedDays(run, book)}`,
        })),
      };
    return {
      ...question,
      text: `${label} already has ${days} off.`,
      choices: opens.map((row) => ({
        label: `Open ${shiftPlace(row)}`,
        text: `${typed} open ${codeAndClock(row).toLowerCase().replace("–", "-")} ${typedDays({ first: row.schedule_date, last: row.schedule_date }, book)}`,
      })),
    };
  }
  const request = sameRequest(check, action);
  const others = check.requested.filter((entry) => entry !== request);
  return {
    text: join(
      request && `Approves what ${short} asked for.`,
      opens.length > 0
        ? `Opens ${shiftList(opens)}.`
        : locked.length + elsewhere.length === 0 && "No shifts to move.",
      // A night that starts the day before is in the way too.
      ...opens
        .filter((row) => row.schedule_date < action.first)
        .map(
          (row) =>
            `The one on ${dayText(row.schedule_date)} ends at ${row.shift_end_snapshot} the next day.`,
        ),
      locked.length > 0 &&
        `${shiftList(locked)} ${locked.length === 1 ? "is locked and stays" : "are locked and stay"} with ${short}.`,
      elsewhere.length > 0 &&
        `${plural(elsewhere.length, "shift")} in other schedules ${elsewhere.length === 1 ? "is" : "are"} left to move: ${andList(
          elsewhere
            .slice(0, 3)
            .map(
              (row) =>
                `${positionLabel(row)} on ${dayText(row.actual_start_datetime.slice(0, 10))}`,
            ),
        )}${elsewhere.length > 3 ? " and more" : ""}.`,
      others.length > 0 &&
        `${short} also asked for ${andList(entryDays(others).map(({ first, last }) => rangeText(first, last)))}, which still waits in the Inbox.`,
    ),
    choices: others.map(({ start_date, end_date }) => ({
      label: `Approve ${rangeText(start_date, end_date)}`,
      text: `${typed} off ${typedDays({ first: start_date, last: end_date }, book)}`,
    })),
    button: request ? "Approve time off" : "Add time off",
    isReady: true,
    byEnter: true,
    tone: locked.length + elsewhere.length > 0 ? "caution" : "plain",
  };
}

/** Why someone cannot work it. The shift in the way can be a day later. */
const why = (one: RankedCandidate) =>
  one.clash && one.assignable
    ? `works ${shiftPlace(one.clash)} at that time`
    : whyNot({ ...one, clash: null });

function assignOutcome(
  { from }: Extract<Action, { kind: "assign" }>,
  person: RankedCandidate,
  book: Book,
): Outcome {
  const taken = from !== null && `Takes it from ${book.person(from).label}.`;
  const { short } = book.person(person.employeeId);
  const base = { choices: [], isReady: true };
  if (!person.assignable)
    return {
      ...base,
      text: `${short} ${why(person)}.`,
      button: null,
      isReady: false,
      byEnter: false,
      tone: "off",
    };
  if (person.tone === "off")
    return {
      ...base,
      text: join(
        taken,
        `${short} ${why(person)}.`,
        person.reasons.length > 1 &&
          `Check: ${person.reasons
            .slice(1)
            .map((reason) => reason.text)
            .join(", ")}.`,
      ),
      button: "Assign anyway",
      byEnter: false,
      tone: "off",
    };
  return {
    ...base,
    text: join(
      taken,
      person.tone === "caution"
        ? `Check: ${person.summary}.`
        : `No problems. ${hoursChange(person)} that week.`,
    ),
    button: "Assign",
    byEnter: true,
    tone: person.tone === "caution" ? "caution" : "plain",
  };
}

function swapOutcome(
  { first, second }: Extract<Action, { kind: "swap" }>,
  people: readonly RankedCandidate[],
  book: Book,
): Outcome {
  const name = (row: typeof first) =>
    book.person(row.assigned_employee_id!).short;
  const gets = `${name(first)} gets ${codeAndClock(second)}, ${name(second)} gets ${codeAndClock(first)}.`;
  const bad = people.filter((one) => one.tone === "off");
  const check = people.filter((one) => one.tone === "caution");
  const nameOf = (one: RankedCandidate) => book.person(one.employeeId).short;
  const isBlocked = bad.length > 0 || people.length < 2;
  return {
    text: isBlocked
      ? bad.length > 0
        ? sentence(bad.map((one) => `${nameOf(one)} ${why(one)}`).join(", "))
        : "One of them cannot be checked for that shift."
      : join(
          gets,
          ...check.map((one) => `Check ${nameOf(one)}: ${one.summary}.`),
          check.length === 0 && "No problems.",
        ),
    choices: [],
    button: isBlocked ? null : "Swap",
    isReady: !isBlocked,
    byEnter: !isBlocked,
    tone: isBlocked ? "off" : check.length > 0 ? "caution" : "plain",
  };
}

const buttonOf: Record<Action["kind"], string> = {
  go: "Go",
  person: "Go",
  assign: "Assign",
  off: "Add time off",
  sick: "Find who covers",
  open: "Open",
  swap: "Swap",
};

export function outcomeOf(
  reading: Reading,
  check: ChangeCheck,
  book: Book,
  canChange: boolean,
): Outcome {
  const { action, message, rank } = reading;
  const base = {
    text: message,
    choices: reading.choices,
    button: null,
    isReady: false,
    byEnter: false,
    tone: "plain",
  } as const;
  if (rank) {
    if (check.error)
      return {
        ...base,
        text: `${message} Couldn’t check who can work it. ${check.error}`,
        tone: "off",
      };
    if (!check.ranked)
      return { ...base, text: `${message} Checking who can work it…` };
    const lit = check.ranked.filter((one) => one.tone !== "off");
    const nobody =
      check.ranked.length > 0
        ? "Nobody is free without a clash."
        : "The staff list is empty. Type “people” to add someone.";
    return {
      ...base,
      text: lit.length > 0 ? message : `${message} ${nobody}`,
      choices: [
        ...reading.choices,
        ...lit.map((one) => ({
          label: `${one.name}, ${one.reasons[0]?.tag ?? hoursChange(one)}`,
          text: `${book.person(one.employeeId).typed} ${rank.text}`,
        })),
      ].slice(0, MOST_PEOPLE),
    };
  }
  if (!action) return base;
  const button = buttonOf[action.kind];
  const ready = { ...base, button, isReady: true, byEnter: true };
  switch (action.kind) {
    case "go":
      return {
        ...ready,
        text: message
          ? `${message} Enter only goes to ${dayText(action.date)}.`
          : `Goes to ${dayText(action.date)}.`,
      };
    case "person": {
      const { label } = book.person(action.id);
      const shows = `Shows ${label}.`;
      return {
        ...ready,
        text: message
          ? `${message} Enter only shows ${label}.`
          : canChange && book.person(action.id).active
            ? `${shows} Add a shift and a day, or “off” and the days.`
            : shows,
      };
    }
    case "sick":
      return {
        ...ready,
        text: `Opens the call-off for ${shiftPlace(action.row)}. Nothing is saved yet.`,
      };
    case "open": {
      const { rows, locked } = action;
      return {
        ...ready,
        text: join(
          `Opens ${shiftList(rows)}.`,
          locked.length > 0 &&
            `${shiftList(locked)} ${locked.length === 1 ? "is locked and stays" : "are locked and stay"}.`,
        ),
        button: rows.length === 1 ? "Open shift" : `Open ${rows.length} shifts`,
        tone: locked.length > 0 ? "caution" : "plain",
      };
    }
    default:
  }
  if (check.error)
    return {
      ...base,
      text: `Couldn’t check the rules, so nothing can be saved. ${check.error}`,
      tone: "off",
    };
  const checking = { ...base, text: "Checking the rules…", button };
  if (check.isChecking) return checking;
  switch (action.kind) {
    case "off":
      return check.timeOff
        ? timeOffOutcome(action, check.timeOff, book)
        : checking;
    case "swap":
      return check.swap ? swapOutcome(action, check.swap, book) : checking;
    case "assign":
      return check.person
        ? assignOutcome(action, check.person, book)
        : {
            ...base,
            text: `${book.person(action.id).label} can’t be checked for this shift.`,
            tone: "off",
          };
  }
}

/** Said once typing pauses: what was understood, then the result. */
export function spoken(reading: Reading, outcome: Outcome) {
  const parts = [reading.who, reading.what, reading.when].filter(Boolean);
  const { choices } = outcome;
  return join(
    parts.length > 0 && sentence(parts.join(", ")),
    outcome.text,
    outcome.button !== null &&
      outcome.isReady &&
      (outcome.byEnter
        ? `Enter: ${outcome.button}.`
        : `${outcome.button} has its own button.`),
    choices.length > 0 &&
      `${countWord(choices.length)} ${choices.length === 1 ? "choice" : "choices"}, with the down arrow.`,
  );
}

/** The rows an action would leave with someone else, or open. */
export function movesOf(
  action: Action | null,
  check: ChangeCheck,
): readonly (readonly [string, string | null])[] {
  switch (action?.kind) {
    case "assign":
      return [[action.row.id, action.id]];
    case "open":
      return action.rows.map((row) => [row.id, null]);
    case "off":
      return check.timeOff && check.timeOff.approved.length === 0
        ? check.timeOff.opens.map((row) => [row.id, null])
        : [];
    case "swap":
      return [
        [action.first.id, action.second.assigned_employee_id],
        [action.second.id, action.first.assigned_employee_id],
      ];
    default:
      return [];
  }
}
/** Whether a proposed row ended up as it was proposed. */
export const isMoved = (row: Assignment | undefined, to: string | null) =>
  row !== undefined &&
  (to === null ? isOpen(row) : row.assigned_employee_id === to);
