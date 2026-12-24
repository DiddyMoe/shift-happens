import { hoursChange, type RankedCandidate } from "../lib/candidateRanking";
import { formatHours, hoursText } from "../lib/duration";
import {
  boardCellKey,
  type BoardCellMark,
  type BoardFocus,
} from "../schedule/boardFocus";
import { movesOf } from "./outcome";
import type { Book } from "./parse";
import type { Reading } from "./resolve";
import type { ChangeCheck } from "./useChangeCheck";

/** The week's hours after the change, as on the other tools' cells. */
function markOf(person: RankedCandidate): BoardCellMark {
  const { name, tone, reasons, summary, hoursAfter } = person;
  return {
    label: formatHours(hoursAfter),
    short: hoursText(Math.round(hoursAfter / 6) * 6),
    note: reasons[0]?.tag ?? "ready",
    title: `${name}: ${hoursChange(person)}, ${summary}`,
    tone,
  };
}

/** What a typed line shows on the board before it is saved. */
export function previewOf(
  { action, rank, people, days }: Reading,
  check: ChangeCheck,
  book: Book,
): BoardFocus | null {
  const row = rank?.row ?? (action?.kind === "assign" ? action.row : null);
  const canTake = (check.ranked ?? []).filter((one) => one.tone !== "off");
  // Beside a shift there is no room for a mark. The choices say it too.
  const free = canTake.filter(
    ({ employeeId }) =>
      !book.roster.byPerson
        .get(employeeId)
        ?.some((one) => one.schedule_date === rank?.row.schedule_date),
  );
  const lit = rank
    ? canTake.map(({ employeeId }) => employeeId)
    : action?.kind === "assign" && action.from !== null
      ? [...people, action.from]
      : people;
  const isHere = days && days.last >= book.first && days.first <= book.last;
  const from = isHere
    ? days.first < book.first
      ? book.first
      : days.first
    : null;
  const date = row?.schedule_date ?? from;
  const moves = movesOf(action, check);
  if (lit.length === 0 && !date) return null;
  return {
    source: "type-it",
    ...(lit.length > 0 && { litEmployees: new Set(lit) }),
    ...(date && { date }),
    ...(moves.length > 0 && { moves: new Map(moves) }),
    ...(rank &&
      free.length > 0 && {
        marks: new Map(
          free.map((person) => [
            boardCellKey(person.employeeId, rank.row.schedule_date),
            markOf(person),
          ]),
        ),
      }),
    ...(action?.kind === "off" && {
      timeOff: [
        {
          employeeId: action.id,
          startDate: action.first,
          endDate: action.last,
        },
      ],
    }),
  };
}

/** The same text for two previews that draw the same. */
export const previewKey = (focus: BoardFocus | null) =>
  focus &&
  JSON.stringify([
    focus.date,
    [...(focus.litEmployees ?? [])],
    [...(focus.moves ?? [])],
    [...(focus.marks ?? [])],
    focus.timeOff,
  ]);
