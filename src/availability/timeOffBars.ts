import { rangeText } from "../inbox/words";
import type { Entry, EntryData, PtoEntry } from "../lib/availabilityPto";
import {
  approvedWindows,
  entryDatesInWindow,
  entryHours,
  lastTouchedDate,
  overlappingCoworkerIds,
} from "./intervalPreview";

/** How an entry is drawn: approved, waiting for an answer, denied, cannot
 * work, or can work. */
export type BarKind = "off" | "asked" | "denied" | "away" | "can";

/** The order from the top when a person has several on one day. */
const LANE_ORDER: readonly BarKind[] = [
  "off",
  "asked",
  "away",
  "can",
  "denied",
];

/** Null for canceled time off, which has no effect and isn't drawn. */
export function barKind(entry: Entry): BarKind | null {
  if ("status" in entry) {
    switch (entry.status) {
      case "approved":
        return "off";
      case "requested":
        return "asked";
      case "denied":
        return "denied";
      case "canceled":
        return null;
    }
  }
  switch (entry.entry_type) {
    case "unavailable":
    case "hard_block":
      return "away";
    case "available":
    case "preferred":
      return "can";
  }
}

export interface Bar {
  readonly entry: Entry;
  readonly kind: BarKind;
  /** First and last column, counted from the first day on screen. */
  readonly from: number;
  readonly to: number;
  readonly startsBefore: boolean;
  readonly endsAfter: boolean;
  /** Its place from the top when the person has several on one day. */
  readonly lane: number;
}

export interface PersonBars {
  readonly lanes: number;
  readonly bars: readonly Bar[];
}

export function barsByPerson(
  entries: readonly Entry[],
  dates: readonly string[],
): ReadonlyMap<string, PersonBars> {
  const datesFor = entryDatesInWindow(dates);
  const column = new Map(dates.map((date, i) => [date, i]));
  const found = new Map<string, Omit<Bar, "lane">[]>();
  for (const entry of entries) {
    const kind = barKind(entry);
    if (!kind) continue;
    const last = lastTouchedDate(entry);
    const touched = datesFor(entry, last);
    const first = touched[0];
    if (first === undefined) continue;
    const from = column.get(first) ?? 0;
    const bars = found.get(entry.employee_id) ?? [];
    bars.push({
      entry,
      kind,
      from,
      to: from + touched.length - 1,
      startsBefore: entry.start_date < first,
      endsAfter: last > touched.at(-1)!,
    });
    found.set(entry.employee_id, bars);
  }
  const people = new Map<string, PersonBars>();
  for (const [id, bars] of found) {
    bars.sort(
      (a, b) =>
        LANE_ORDER.indexOf(a.kind) - LANE_ORDER.indexOf(b.kind) ||
        a.from - b.from ||
        a.entry.id.localeCompare(b.entry.id),
    );
    const lanes: { from: number; to: number }[][] = [];
    const placed = bars.map((bar) => {
      let lane = lanes.findIndex((used) =>
        used.every((other) => other.to < bar.from || other.from > bar.to),
      );
      if (lane < 0) lane = lanes.push([]) - 1;
      lanes[lane]!.push(bar);
      return { ...bar, lane };
    });
    people.set(id, { lanes: lanes.length, bars: placed });
  }
  return people;
}

/** What a bar says when it is wide enough. */
export function barWord({ entry, kind }: Pick<Bar, "entry" | "kind">) {
  switch (kind) {
    case "off":
      return "Off";
    case "asked":
      return "Asked";
    case "denied":
      return "Denied";
    case "away":
      return "Away";
    case "can":
      return "entry_type" in entry && entry.entry_type === "preferred"
        ? "Prefers"
        : "Can work";
  }
}

/** The kind in a sentence, as in "Ben Okafor, asked for time off, …". */
function kindText(entry: Entry) {
  if ("status" in entry) {
    switch (entry.status) {
      case "approved":
        return "approved time off";
      case "requested":
        return "asked for time off";
      case "denied":
        return "denied time off";
      case "canceled":
        return "canceled time off";
    }
  }
  switch (entry.entry_type) {
    case "unavailable":
      return "unavailable";
    case "hard_block":
      return "hard block";
    case "available":
      return "available";
    case "preferred":
      return "preferred hours";
  }
}

/** Kind, dates and hours. Never the notes: those show only in the opened
 * entry. */
export function entryText(entry: Entry) {
  return `${kindText(entry)}, ${rangeText(entry.start_date, entry.end_date)}, ${entryHours(entry).toLowerCase()}`;
}

/** Who is away on one day. Each person counts once: approved time off first,
 * then cannot work, then asked. */
export interface DayPeople {
  readonly off: readonly string[];
  readonly away: readonly string[];
  readonly asked: readonly string[];
}

const NOBODY: DayPeople = { off: [], away: [], asked: [] };
const DAY_RANK = { off: 0, away: 1, asked: 2 } as const;
type DayKind = keyof typeof DAY_RANK;

export function peopleByDay(
  entries: readonly Entry[],
  dates: readonly string[],
  active: (id: string) => boolean,
): readonly DayPeople[] {
  const datesFor = entryDatesInWindow(dates);
  const kinds = new Map<string, Map<string, DayKind>>();
  for (const entry of entries) {
    const kind = barKind(entry);
    if (kind !== "off" && kind !== "away" && kind !== "asked") continue;
    if (!active(entry.employee_id)) continue;
    for (const date of datesFor(entry)) {
      const day = kinds.get(date) ?? new Map<string, DayKind>();
      const known = day.get(entry.employee_id);
      if (!known || DAY_RANK[kind] < DAY_RANK[known])
        day.set(entry.employee_id, kind);
      kinds.set(date, day);
    }
  }
  return dates.map((date) => {
    const day = kinds.get(date);
    if (!day) return NOBODY;
    const having = (kind: DayKind) =>
      [...day].flatMap(([id, own]) => (own === kind ? [id] : []));
    return { off: having("off"), away: having("away"), asked: having("asked") };
  });
}

export type NightHours = Pick<EntryData, "start_time" | "end_time">;

type Windows = ReturnType<typeof approvedWindows>;

/** When night staff can't work, for `nightStaffAway`. */
export function nightStaffWindows(
  entries: readonly Entry[],
  nightStaff: ReadonlySet<string>,
): Windows {
  return approvedWindows(
    entries
      .filter((entry) => {
        const kind = barKind(entry);
        return kind === "off" || kind === "away";
      })
      .sort((a, b) => a.start_date.localeCompare(b.start_date)),
    (id) => nightStaff.has(id),
  );
}

/** Night staff who are away each night: when anything they have overlaps its
 * hours. A whole day off counts for two nights, the one that ends that morning
 * and the one that starts that evening. `blocking` has to include the day after
 * the last date. */
export function nightStaffAway(
  blocking: Windows,
  dates: readonly string[],
  hours: NightHours,
): readonly ReadonlySet<string>[] {
  return dates.map((date) => {
    const night: EntryData = {
      ...hours,
      employee_id: "",
      start_date: date,
      end_date: date,
      is_full_day: false,
      active_status: "active",
      notes: null,
    };
    return overlappingCoworkerIds(night, blocking);
  });
}

/** The entries read for the dates, corrected with the answers given on this
 * page since. A denied request leaves the saved list but stays on the page. */
export function withAnswers(
  pto: readonly PtoEntry[],
  answered: readonly PtoEntry[],
): readonly PtoEntry[] {
  const own = new Map(answered.map((entry) => [entry.id, entry]));
  const merged = pto.map((entry) => {
    const answer = own.get(entry.id);
    own.delete(entry.id);
    return answer && answer.revision >= entry.revision ? answer : entry;
  });
  return [...merged, ...own.values()].sort((a, b) =>
    a.start_date.localeCompare(b.start_date),
  );
}
