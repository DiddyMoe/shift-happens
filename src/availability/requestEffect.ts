import { MAX_DAYS, shiftsSentence } from "../inbox/requestText";
import type { RequestCheck } from "../inbox/useRequestChecks";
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
import {
  barKind,
  nightStaffAway,
  nightStaffWindows,
  type BarKind,
  type NightHours,
} from "./timeOffBars";
import { daysFrom } from "./timeOffWeeks";

/** Who is away around the requests, read once for all of them. `entries` are in
 * start-date order, with the answers given on this page; `names` holds active
 * staff only. */
export function awayWindows(
  entries: readonly Entry[],
  names: ReadonlyMap<string, string>,
  nightStaff: ReadonlySet<string>,
) {
  const having = (kind: BarKind) =>
    approvedWindows(
      entries.filter((entry) => barKind(entry) === kind),
      (id) => names.has(id),
    );
  return {
    off: having("off"),
    away: having("away"),
    night: nightStaffWindows(entries, nightStaff),
  };
}

/** What is known about the days the requests ask for. */
export interface Surroundings {
  /** Null when it couldn't be read. */
  readonly windows: ReturnType<typeof awayWindows> | null;
  /** The requests still waiting for an answer, the one asked about included. */
  readonly asked: ReturnType<typeof approvedWindows>;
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
    Math.min(
      daysBetween(entry.start_date, lastTouchedDate(entry)) + 1,
      MAX_DAYS,
    ),
  ).map((day) => day.date);

function peopleSentences(
  entry: PtoEntry,
  { windows, asked: requests, names }: Surroundings,
) {
  if (!windows) return ["Couldn't check who else is away."];
  const named = (ids: ReadonlySet<string>) =>
    ids.size > NAMED
      ? plural(ids.size, "other person", "other people")
      : andList([...ids].map((id) => names.get(id) ?? "Employee"));
  const verb = (ids: ReadonlySet<string>) => (ids.size === 1 ? "is" : "are");
  const off = overlappingCoworkerIds(entry, windows.off);
  const away = new Set(
    [...overlappingCoworkerIds(entry, windows.away)].filter(
      (id) => !off.has(id),
    ),
  );
  const asked = overlappingCoworkerIds(entry, requests);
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
  { windows, nightStaff, nightHours }: Surroundings,
) {
  if (!windows || !nightStaff.has(entry.employee_id)) return [];
  // The night before ends on the first requested morning.
  const nightBefore = moveDate(entry.start_date, -1);
  const dates = nightBefore ? [nightBefore, ...requested] : requested;
  const others = nightStaffAway(windows.night, dates, nightHours);
  const own = nightStaffAway(
    approvedWindows([entry], () => true),
    dates,
    nightHours,
  );
  let most = 0;
  let worst: string[] = [];
  dates.forEach((date, i) => {
    // Only the nights this request adds an absence to.
    if (!own[i]!.size || others[i]!.has(entry.employee_id)) return;
    const away = others[i]!.size + 1;
    if (away < most) return;
    if (away > most) worst = [];
    most = away;
    worst.push(date);
  });
  // A request longer than the days gone through still ends on its own date.
  if (worst.length && worst.at(-1) === dates.at(-1))
    worst.push(lastTouchedDate(entry));
  return worst.length
    ? [
        `Leaves ${nightStaff.size - most} of ${nightStaff.size} night staff, ${datesText(worst)}.`,
      ]
    : [];
}

/** What approving would do, in a few short sentences. */
export function requestEffect(
  entry: PtoEntry,
  check: RequestCheck | "skipped" | undefined,
  around: Surroundings,
) {
  if (!check) return "Checking the schedule…";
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
    ...peopleSentences(entry, around),
    ...openSentence(dates, around.shiftsOn),
    ...nightSentence(entry, dates, around),
  ].join(" ");
}
