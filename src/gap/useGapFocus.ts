import { useMemo } from "react";
import { positionLabel, type AssignmentIndex } from "../lib/board";
import { hoursChange, type RankedCandidate } from "../lib/candidateRanking";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import type { Assignment } from "../lib/schedules";
import { timeOfDayOf } from "../lib/timeOfDay";
import {
  boardCellKey,
  type BoardCellMark,
  type BoardFocus,
  type BoardReason,
  type BoardSection,
} from "../schedule/boardFocus";

const groups = [
  ["ready", "Ready to take it"],
  ["caution", "Possible, with a trade-off"],
  ["off", "Not possible"],
] as const;

/** Few words for the space beside a name: every trade-off, but only the first
 * thing that rules someone out. */
const reasonBeside = ({ tone, reasons, summary }: RankedCandidate) =>
  tone === "caution"
    ? reasons.map((r) => r.tag).join(", ")
    : (reasons[0]?.tag ?? summary);

/**
 * The staff board while it answers who can take one open shift. Until the
 * check is back, it only marks the day.
 */
export function useGapFocus({
  row,
  ranked,
  roster,
  disabled,
  onAssign,
}: {
  row: Assignment | null;
  ranked: readonly RankedCandidate[] | null;
  roster: Pick<AssignmentIndex, "byPerson"> | undefined;
  disabled: boolean;
  /** Keep it stable, because a new one redraws the board. */
  onAssign: (person: RankedCandidate) => void;
}): BoardFocus | null {
  return useMemo(() => {
    if (!row) return null;
    const date = row.schedule_date;
    const day: BoardFocus = { source: "gap", date, period: timeOfDayOf(row) };
    if (!ranked) return day;

    const place = `${positionLabel(row)} on ${dayTitle(date)}`;
    const marks = new Map<string, BoardCellMark>();
    const reasons = new Map<string, BoardReason>();
    for (const person of ranked) {
      const { employeeId, name, tone, summary, hoursAfter } = person;
      reasons.set(employeeId, { text: reasonBeside(person), tone });
      if (tone === "off") continue;
      const hours = hoursChange(person);
      const works = roster?.byPerson
        .get(employeeId)
        ?.some((s) => s.schedule_date === date);
      marks.set(boardCellKey(employeeId, date), {
        // Beside a card there is room for one number only.
        label: works ? `→ ${formatHours(hoursAfter)}` : hours,
        title: `Assign ${name}: ${hours}, ${summary}`,
        tone,
        action: {
          label: `Assign ${place} to ${name}, ${hours}, ${summary}`,
          onSelect: () => onAssign(person),
          disabled,
        },
      });
    }
    const sections = groups.flatMap<BoardSection>(([tone, title]) => {
      const people = ranked.filter((person) => person.tone === tone);
      return people.length
        ? [
            {
              id: tone,
              title,
              tone,
              employeeIds: people.map((person) => person.employeeId),
            },
          ]
        : [];
    });
    return { ...day, sections, marks, reasons };
  }, [row, ranked, roster, disabled, onAssign]);
}
