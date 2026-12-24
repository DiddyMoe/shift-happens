import { useMemo } from "react";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { dateSpanLabel } from "../lib/board";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { readCommandResult } from "../lib/ipc";
import {
  listAssignments,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import type { NeighborSchedules, StripWeek } from "./boardWeeks";

const none: readonly Assignment[] = [];

export interface NeighborShifts {
  /** The neighboring schedules that reach into the strip. */
  readonly schedules: readonly Schedule[];
  /** Their shifts, by date. Read-only on this board. */
  readonly assignments: readonly Assignment[];
  /** What a card of each of them says about where it is from. */
  readonly outsideText: ReadonlyMap<string, string>;
  /** Until this is true an empty day says nothing about the neighbor. */
  readonly ready: boolean;
  readonly error: string;
  readonly reload: () => void;
}

/**
 * Loads the shifts of the neighboring schedules that the strip shows. When the
 * screen around it could not read them either, and says so, these are read
 * again as soon as that has worked.
 */
export function useNeighborShifts(
  weeks: readonly StripWeek[] | undefined,
  neighbors: NeighborSchedules,
  besideFailed = false,
): NeighborShifts {
  const first = weeks?.[0]?.first ?? "";
  const last = weeks?.at(-1)?.last ?? "";
  const schedules = useMemo(
    () =>
      [...neighbors.previous, ...neighbors.next].filter(
        (s) => first !== "" && s.start_date <= last && s.end_date >= first,
      ),
    [neighbors, first, last],
  );
  const key = schedules.length
    ? [...schedules.map((s) => `${s.id}:${s.revision}`), besideFailed].join("|")
    : null;
  const query = useAsyncQuery(key, async () => {
    const lists = await Promise.all(
      schedules.map((s) => listAssignments(s.id).then(readCommandResult)),
    );
    return lists
      .flat()
      .sort((a, b) =>
        a.schedule_date < b.schedule_date
          ? -1
          : a.schedule_date > b.schedule_date
            ? 1
            : 0,
      );
  });
  useOtherScreenChanges(query.reload);
  const outsideText = useMemo(
    () =>
      new Map(
        schedules.map((s) => [
          s.id,
          `Part of ${dateSpanLabel(s.start_date, s.end_date)}`,
        ]),
      ),
    [schedules],
  );
  const ready = key === null || (query.data !== null && !query.stale);
  const assignments = key !== null && ready ? (query.data ?? none) : none;
  return useMemo(
    () => ({
      schedules,
      assignments,
      outsideText,
      ready,
      error: query.error,
      reload: query.reload,
    }),
    [schedules, assignments, outsideText, ready, query.error, query.reload],
  );
}
