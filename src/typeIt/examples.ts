import { isOpen, positionLabel } from "../lib/board";
import { moveDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import { typedDays } from "./dates";
import { parse, type Book } from "./parse";
import { resolve, type Action } from "./resolve";

/**
 * A few lines that would work right now, made of this schedule's own people,
 * shifts and days. Each one is read the way the field reads it, so an example
 * never ends in a question.
 */
export function examplesFor(book: Book, canChange: boolean): readonly string[] {
  const { roster, people } = book;
  const dayOf = (date: string) => typedDays({ first: date, last: date }, book);
  const start = book.today > book.first ? book.today : book.first;
  const coming = roster.rows.filter((row) => row.schedule_date >= start);
  const rows = coming.length > 0 ? coming : roster.rows;
  const active = people.filter((person) => person.active);
  const used = new Set<string>();
  const does = (text: string, kind: Action["kind"]) =>
    resolve(parse(text, book), book, []).action?.kind === kind;
  const found: string[] = [];

  /** Someone who works this shift on other days and is off around this one. */
  function freeFor(row: Assignment) {
    const code = book.callsOf(row).code;
    const near = [-1, 0, 1].map((step) => moveDate(row.schedule_date, step));
    const isFree = (id: string) =>
      !(roster.byPerson.get(id) ?? []).some((shift) =>
        near.includes(shift.schedule_date),
      );
    const free = active.filter(({ id }) => !used.has(id) && isFree(id));
    return (
      free.find(({ id }) =>
        roster.byPerson
          .get(id)
          ?.some((shift) => book.callsOf(shift).code === code),
      ) ?? free[0]
    );
  }

  if (canChange) {
    for (const row of rows) {
      if (found.length === 2) break;
      if (!isOpen(row) || row.locked) continue;
      const person = freeFor(row);
      if (!person) continue;
      const text = `${person.typed} ${positionLabel(row)} ${dayOf(row.schedule_date)}`;
      if (!does(text, "assign")) continue;
      used.add(person.id);
      found.push(text);
    }
    for (const person of active) {
      const row = roster.byPerson
        .get(person.id)
        ?.find((shift) => shift.schedule_date >= rows[0]!.schedule_date);
      if (used.has(person.id) || !row) continue;
      const text = `${person.typed} off ${dayOf(row.schedule_date)}`;
      if (!does(text, "off")) continue;
      used.add(person.id);
      found.push(text);
      break;
    }
  } else {
    const person = active.find(({ id }) => roster.byPerson.has(id));
    if (person && does(person.typed, "person")) found.push(person.typed);
  }
  // A day to jump to that the board does not show yet.
  const far = moveDate(start, 14);
  const day = far <= book.last ? far : book.last;
  if (does(dayOf(day), "go")) found.push(dayOf(day));
  return found.map((text) => text.toLowerCase());
}
