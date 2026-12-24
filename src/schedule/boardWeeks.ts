import { weekdayOffset } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import { localWeekday, moveDate, parseLocalDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import { anchoredTwoWeekRange } from "../lib/schedulingPolicy";
import type { Schedule } from "../lib/schedules";
import type { BoardDay } from "./useBoardNavigation";

/** Which schedule a day outside the open one belongs to. */
export type NeighborSide = "previous" | "next";

export interface StripWeek {
  readonly first: string;
  readonly last: string;
  readonly dates: readonly string[];
  /** Null for a week that holds a day of the open schedule. */
  readonly side: NeighborSide | null;
  readonly shown: boolean;
}

export interface NeighborSchedules {
  readonly previous: readonly Schedule[];
  readonly next: readonly Schedule[];
}

const mostWeeks = 6;

/** The first day of the week that turning the page leads to, if it can turn. */
export function turnedPage(
  strip: { weeks: readonly StripWeek[]; from: number; size: number },
  step: number,
): string | undefined {
  // Back is the page that holds the week before this one: the last page can
  // overlap it, so a full page back could skip a week.
  if (step < 0) return strip.weeks[strip.from - 1]?.first;
  const last = strip.weeks.length - strip.size;
  if (strip.from >= last) return undefined;
  // The last weeks can overlap the ones before them, so only the very last
  // week leads to them.
  const at = strip.from + strip.size;
  return strip.weeks[at > last ? strip.weeks.length - 1 : at]?.first;
}

/**
 * The schedules right before and right after this one, nearest first, as far
 * as the longest view can reach. Two drafts can cover the same dates, so a
 * final schedule wins, then the nearest one, then the newest.
 */
export function neighboringSchedules(
  schedules: readonly Schedule[],
  current: Schedule,
): NeighborSchedules {
  const others = schedules.filter(
    (s) => s.id !== current.id && s.archived_at === null,
  );
  const chain = (forward: boolean) => {
    const found: Schedule[] = [];
    let edge = forward ? current.end_date : current.start_date;
    const limit = moveDate(edge, (forward ? 7 : -7) * mostWeeks);
    while (edge && limit && (forward ? edge < limit : edge > limit)) {
      const near = moveDate(edge, forward ? 7 : -7);
      const [best] = others
        .filter((s) =>
          forward
            ? s.start_date > edge && s.start_date <= near
            : s.end_date < edge && s.end_date >= near,
        )
        .sort(
          (a, b) =>
            Number(a.status === "draft") - Number(b.status === "draft") ||
            (forward
              ? a.start_date.localeCompare(b.start_date)
              : b.end_date.localeCompare(a.end_date)) ||
            b.created_at.localeCompare(a.created_at),
        );
      if (!best) break;
      found.push(best);
      edge = forward ? best.end_date : best.start_date;
    }
    return found;
  };
  return { previous: chain(false), next: chain(true) };
}

/**
 * The weeks of the strip above the board and the days it shows. A schedule
 * shorter than the chosen length is completed with the weeks after it, then
 * with the weeks before it, where a neighboring schedule covers them. Two
 * weeks at a time are the two of a pay period, once Rules knows when one starts.
 */
export function boardWeeks({
  start,
  end,
  weekStart,
  payPeriodStart,
  weeks,
  anchor,
  neighbors,
}: {
  start: string;
  end: string;
  weekStart: Weekday;
  /** The first day of any pay period. */
  payPeriodStart: string | null;
  weeks: PeriodWeeks;
  anchor: string;
  neighbors: NeighborSchedules;
}) {
  const parsed = parseLocalDate(start);
  if (!parsed.ok || end < start) return null;
  const firstWeek = moveDate(start, -weekdayOffset(parsed.value, weekStart));
  if (!firstWeek) return null;
  const own: string[] = [];
  for (let at = firstWeek; at && at <= end; at = moveDate(at, 7)) own.push(at);

  const covers = (list: readonly Schedule[], first: string, last: string) =>
    list.some((s) => s.start_date <= last && s.end_date >= first);
  const reach = (list: readonly Schedule[], from: string, step: 7 | -7) => {
    const found: string[] = [];
    for (
      let at = moveDate(from, step);
      at && found.length < mostWeeks && covers(list, at, moveDate(at, 6));
      at = moveDate(at, step)
    )
      found.push(at);
    return found;
  };
  const after = reach(neighbors.next, own.at(-1)!, 7);
  const before = reach(neighbors.previous, own[0]!, -7);
  const fill = (total: number) => {
    const room = Math.max(0, total - own.length);
    const next = Math.min(after.length, room);
    const previous = Math.min(before.length, room - next);
    return [
      ...before.slice(0, previous).reverse(),
      ...own,
      ...after.slice(0, next),
    ];
  };
  const weekOf = (list: readonly string[]) =>
    list.findIndex((first) => anchor >= first && anchor <= moveDate(first, 6));

  let list = fill(weeks);
  let at = weekOf(list);
  // A tile of a neighboring week was chosen, or the length got shorter while
  // one was on screen: keep the tiles that lead back.
  if (at < 0) {
    const longest = fill(mostWeeks);
    at = weekOf(longest);
    if (at >= 0) list = longest;
  }
  const reached = at >= 0;
  const ownAt = list.indexOf(own[0]!);
  if (!reached) at = ownAt;
  const size = Math.min(weeks, list.length);
  // A schedule can start in the second week of a pay period.
  const payPeriod =
    weeks === 2 && payPeriodStart
      ? anchoredTwoWeekRange(
          moveDate(own[0]!, 3) || own[0]!,
          payPeriodStart,
          weekStart,
        )
      : null;
  const lead = payPeriod && payPeriod.start < moveDate(own[0]!, -3) ? 1 : 0;
  // Weeks of this schedule keep their pairs whatever stands beside them.
  const inOwn = at >= ownAt && at < ownAt + own.length;
  const from =
    inOwn && size <= own.length
      ? ownAt +
        Math.max(
          0,
          Math.min(
            Math.floor((at - ownAt + lead) / size) * size - lead,
            own.length - size,
          ),
        )
      : Math.max(0, Math.min(at - (at % size), list.length - size));

  const strip: StripWeek[] = list.map((first, index) => {
    const dates = Array.from({ length: 7 }, (_, i) => moveDate(first, i));
    return {
      first,
      last: dates[6]!,
      dates,
      side:
        index < ownAt
          ? "previous"
          : index >= ownAt + own.length
            ? "next"
            : null,
      shown: index >= from && index < from + size,
    };
  });
  const days: BoardDay[] = strip
    .filter((week) => week.shown)
    .flatMap((week, position) =>
      week.dates.map((date, i): BoardDay => {
        const day = parseLocalDate(date);
        const inRange = date >= start && date <= end;
        return {
          date,
          weekday: day.ok ? localWeekday(day.value) : 0,
          inRange,
          startsWeek: position > 0 && i === 0,
          week: week.side === null ? strip.indexOf(week) - ownAt + 1 : null,
          side: inRange
            ? null
            : date < start
              ? covers(neighbors.previous, date, date)
                ? "previous"
                : null
              : covers(neighbors.next, date, date)
                ? "next"
                : null,
        };
      }),
    );
  return { weeks: strip, from, size, reached, days };
}
