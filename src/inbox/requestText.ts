import {
  approvedWindows,
  overlappingCoworkerIds,
} from "../availability/intervalPreview";
import type { PtoEntry } from "../lib/availabilityPto";
import { positionLabel } from "../lib/board";
import { moveDate } from "../lib/localDate";
import { scheduleHref, type Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import { andList, datesText, dayText, daysBetween } from "./words";

/** The part of a shift `get_pto_impact` returns that this page reads. */
export type AffectedShift = Pick<
  Assignment,
  | "id"
  | "schedule_id"
  | "position_seed_key_snapshot"
  | "position_name_snapshot"
  | "position_display_snapshot"
  | "actual_start_datetime"
  | "actual_end_datetime"
>;

/** What approving means for the schedule. `shifts` is null when the check
 * failed. A decision never changes assignments, so the shifts still have to be
 * moved by hand afterwards. */
export function shiftsSentence(
  entry: PtoEntry,
  shifts: readonly AffectedShift[] | null,
  approved: boolean,
) {
  if (!shifts) return "Couldn't check the schedule.";
  if (!shifts.length)
    return entry.start_date !== entry.end_date
      ? "No shifts to move."
      : entry.is_full_day
        ? "No shift that day."
        : "No shift at that time.";
  const codes = [...new Set(shifts.map(positionLabel))];
  const dates = datesText(
    shifts.map((shift) => shift.actual_start_datetime.slice(0, 10)),
  );
  const count =
    codes.length === 1
      ? plural(shifts.length, `${codes[0]!} shift`)
      : codes.length <= 3
        ? `${plural(shifts.length, "shift")} (${andList(codes)})`
        : plural(shifts.length, "shift");
  return approved
    ? `${count} to move, ${dates}.`
    : `Approving leaves ${count} to move, ${dates}.`;
}

/** Opens the first shift to move, on its schedule. */
export function firstShiftHref(shifts: readonly AffectedShift[]) {
  const first = shifts.reduce<AffectedShift | null>(
    (earliest, shift) =>
      earliest && earliest.actual_start_datetime <= shift.actual_start_datetime
        ? earliest
        : shift,
    null,
  );
  return (
    first &&
    `${scheduleHref(first.schedule_id)}&assignment=${encodeURIComponent(first.id)}`
  );
}

/** About ten years: longer than any real absence. A request with a mistyped
 * year can last thousands, too many to go through day by day. */
export const MAX_DAYS = 3660;

/** When a coworker is off, measured against the request's own dates. */
function offDuring(entry: PtoEntry, theirs: readonly PtoEntry[]) {
  const length = Math.min(
    daysBetween(entry.start_date, entry.end_date) + 1,
    MAX_DAYS,
  );
  if (!entry.is_full_day)
    return length === 1 ? "also off at that time" : "also off then";
  const full = theirs.filter((other) => other.is_full_day);
  const covered: number[] = [];
  for (let i = 0; i < length; i++) {
    const date = moveDate(entry.start_date, i);
    if (full.some((o) => o.start_date <= date && o.end_date >= date))
      covered.push(i);
  }
  if (!covered.length)
    return length === 1
      ? "off for part of that day"
      : "off for part of that time";
  if (covered.length === length)
    return length === 1
      ? "also off that day"
      : length === 2
        ? "off both days"
        : "off the whole time";
  if (theirs.length > full.length) return "off for part of that time";
  const first = covered[0]!;
  const last = covered.at(-1)!;
  const day = (index: number) => dayText(moveDate(entry.start_date, index));
  if (covered.length === 1) return `off ${day(first)}`;
  if (last - first + 1 !== covered.length) return "off some of those days";
  if (first === 0) return `off until ${day(last)}`;
  return last === length - 1
    ? `off from ${day(first)}`
    : `off ${day(first)} to ${day(last)}`;
}

const NAMED_COWORKERS = 3;

/** Who else has approved time off then. `approved` is null when it couldn't
 * be read; `names` holds active staff only. */
export function coworkersSentence(
  entry: PtoEntry,
  approved: readonly PtoEntry[] | null,
  names: ReadonlyMap<string, string>,
) {
  if (!approved) return "Couldn't check who else is off.";
  const active = (id: string) => names.has(id);
  const ids = overlappingCoworkerIds(entry, approvedWindows(approved, active));
  if (!ids.size) return "No other time off.";
  if (ids.size > NAMED_COWORKERS)
    return `${plural(ids.size, "other person", "other people")} are off then too.`;
  const byPhrase = new Map<string, string[]>();
  for (const id of ids) {
    const phrase = offDuring(
      entry,
      approved.filter(
        (other) =>
          other.employee_id === id &&
          overlappingCoworkerIds(entry, approvedWindows([other], active)).size,
      ),
    );
    byPhrase.set(phrase, [...(byPhrase.get(phrase) ?? []), names.get(id)!]);
  }
  return (
    [...byPhrase]
      .map(
        ([phrase, people]) =>
          `${andList(people)} ${people.length === 1 ? "is" : "are"} ${phrase}`,
      )
      .join(". ") + "."
  );
}
