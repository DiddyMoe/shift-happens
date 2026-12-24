import { shiftsSentence } from "../inbox/requestText";
import type { RequestCheck } from "../inbox/useRequestChecks";
import type { RequestRow } from "../inbox/useRequestDecisions";
import { andList, datesText, daysBetween } from "../inbox/words";
import type { Entry, PtoEntry } from "../lib/availabilityPto";
import { isOpen, positionLabel } from "../lib/board";
import { moveDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import {
  approvedWindows,
  lastTouchedDate,
  overlappingCoworkerIds,
} from "./intervalPreview";
import { barKind, nightStaffAway, type NightHours } from "./timeOffBars";
import { daysFrom } from "./timeOffWeeks";

/** What is known about the days the requests ask for. */
export interface Surroundings {
  /** In start-date order, with the answers given on this page. Null until it
   * is read. */
  readonly entries: readonly Entry[] | null;
  /** Active staff only. */
  readonly names: ReadonlyMap<string, string>;
  readonly nightStaff: ReadonlySet<string>;
  readonly nightHours: NightHours;
  /** The shifts that start on a date: "none" without a schedule, null when
   * they aren't loaded. */
  readonly shiftsOn: (date: string) => readonly Assignment[] | "none" | null;
}

/** Longer lists of people become a number. */
const NAMED = 3;

export const requestDates = (entry: PtoEntry) =>
  daysFrom(
    entry.start_date,
    daysBetween(entry.start_date, lastTouchedDate(entry)) + 1,
  ).map((day) => day.date);

/** Coworkers with approved time off that overlaps the request. */
export function coworkersOff(
  entry: PtoEntry,
  { entries, names }: Pick<Surroundings, "entries" | "names">,
) {
  return overlappingCoworkerIds(
    entry,
    approvedWindows(
      (entries ?? []).filter((other) => barKind(other) === "off"),
      (id) => names.has(id),
    ),
  );
}

function peopleSentences(
  entry: PtoEntry,
  rows: readonly RequestRow[],
  around: Surroundings,
) {
  const { entries, names } = around;
  if (!entries) return ["Couldn't check who else is away."];
  const named = (ids: ReadonlySet<string>) =>
    ids.size > NAMED
      ? plural(ids.size, "other person", "other people")
      : andList([...ids].map((id) => names.get(id) ?? "Employee"));
  const verb = (ids: ReadonlySet<string>) => (ids.size === 1 ? "is" : "are");
  const active = (id: string) => names.has(id);
  const off = coworkersOff(entry, around);
  const away = overlappingCoworkerIds(
    entry,
    approvedWindows(
      entries.filter((other) => barKind(other) === "away"),
      (id) => active(id) && !off.has(id),
    ),
  );
  const asked = overlappingCoworkerIds(
    entry,
    approvedWindows(
      rows.flatMap((row) => (row.status === "requested" ? [row.entry] : [])),
      active,
    ),
  );
  const parts = [];
  if (off.size) parts.push(`${named(off)} ${verb(off)} off at the same time.`);
  if (away.size)
    parts.push(
      `${named(away)} cannot work ${entry.start_date === entry.end_date ? "that day" : "then"} either.`,
    );
  if (!off.size && !away.size) parts.push("Nobody else is off.");
  if (asked.size) parts.push(`${named(asked)} also asked for time off then.`);
  return parts;
}

function openSentence(
  dates: readonly string[],
  shiftsOn: Surroundings["shiftsOn"],
) {
  const open = dates.flatMap((date) => {
    const shifts = shiftsOn(date);
    return Array.isArray(shifts) ? (shifts as Assignment[]).filter(isOpen) : [];
  });
  if (!open.length) return [];
  const codes = [...new Set(open.map(positionLabel))];
  const what =
    codes.length > NAMED
      ? `${plural(open.length, "shift")} are`
      : `${andList(codes)} ${codes.length === 1 ? "is" : "are"}`;
  const when = datesText(open.map((shift) => shift.schedule_date));
  return [`${what} still open, ${when}.`];
}

/** How many night staff would be left, on the nights with the fewest. */
function nightSentence(
  entry: PtoEntry,
  requested: readonly string[],
  { entries, nightStaff, nightHours }: Surroundings,
) {
  if (!entries || !nightStaff.has(entry.employee_id)) return [];
  // The night before ends on the first requested morning.
  const nightBefore = moveDate(entry.start_date, -1);
  const dates = nightBefore ? [nightBefore, ...requested] : requested;
  const before = nightStaffAway(entries, dates, nightStaff, nightHours);
  const after = nightStaffAway(
    [...entries, { ...entry, status: "approved" }],
    dates,
    nightStaff,
    nightHours,
  );
  let most = 0;
  let worst: string[] = [];
  dates.forEach((date, i) => {
    const away = after[i]!.size;
    if (away === before[i]!.size || away < most) return;
    if (away > most) worst = [];
    most = away;
    worst.push(date);
  });
  return worst.length
    ? [
        `Leaves ${nightStaff.size - most} of ${nightStaff.size} night staff, ${datesText(worst)}.`,
      ]
    : [];
}

/** What approving would do, in a few short sentences. */
export function requestEffect(
  row: RequestRow,
  rows: readonly RequestRow[],
  check: RequestCheck | "skipped" | undefined,
  around: Surroundings,
) {
  if (!check) return "Checking the schedule…";
  const { entry } = row;
  const dates = requestDates(entry);
  const planned = dates.some((date) => around.shiftsOn(date) !== "none");
  const shifts =
    check === "skipped"
      ? "Open the details to see which shifts it falls on."
      : check.shifts?.length === 0 && !planned
        ? "There is no schedule for these dates yet."
        : shiftsSentence(entry, check.shifts, false);
  return [
    shifts,
    ...peopleSentences(entry, rows, around),
    ...openSentence(dates, around.shiftsOn),
    ...nightSentence(entry, dates, around),
  ].join(" ");
}
