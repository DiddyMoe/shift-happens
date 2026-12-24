import { useMemo, useState } from "react";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import type { AttentionSummary } from "../lib/attentionSignals";
import {
  listPto,
  loadSchedulingEntries,
  type PtoEntry,
} from "../lib/availabilityPto";
import type { Employee } from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import { moveDate } from "../lib/localDate";
import { isActive } from "../lib/records";
import {
  getCurrentSchedule,
  listAssignments,
  listSchedules,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { lastTouchedDate } from "./intervalPreview";
import { findHome } from "./timeOffWeeks";

const EVERYONE = { employee_id: null, filter: "active" as const };
const NO_SCHEDULES: readonly Schedule[] = [];

/** The saved schedules, and the one the page opens on. */
export function useHome(today: string) {
  const query = useAsyncQuery("schedules", async () => {
    const [current, schedules] = await Promise.all([
      getCurrentSchedule(),
      listSchedules("non_archived"),
    ]);
    return {
      current: readCommandResult(current),
      schedules: readCommandResult(schedules),
    };
  });
  useOtherScreenChanges(query.reload);
  const { data, error, reload } = query;
  const schedules = data?.schedules ?? NO_SCHEDULES;
  // Without the schedules the page still works; it opens on this week.
  // `schedulesKnown` keeps it from saying that no schedule exists.
  // Once open it stays open while they are read again after a failure, or the
  // answers given there and an open form would be lost.
  const [opened, setOpened] = useState(false);
  if (!opened && (data !== null || error !== "")) setOpened(true);
  const current = data?.current ?? null;
  const home = useMemo(
    () => (opened ? findHome(current, schedules, today) : null),
    [opened, current, schedules, today],
  );
  return { home, schedules, schedulesKnown: data !== null, error, reload };
}

/** Every request that waits for an answer, whatever dates are on screen and
 * whoever the calendar is filtered to. */
export function useRequests(staff: readonly Employee[]) {
  const query = useCommandQuery("requests", () =>
    // Keep notes: approve, deny and undo send the whole entry back.
    listPto({ ...EVERYONE, start_date: null, end_date: null }, "requested"),
  );
  useOtherScreenChanges(query.reload);
  const pending = useMemo<AttentionSummary["pendingPto"]>(() => {
    const names = new Map(
      staff.filter(isActive).map((e) => [e.id, e.display_name]),
    );
    return (query.data ?? [])
      .flatMap((entry) => {
        const employeeName = names.get(entry.employee_id);
        return employeeName === undefined ? [] : [{ entry, employeeName }];
      })
      .sort((a, b) => a.entry.start_date.localeCompare(b.entry.start_date));
  }, [query.data, staff]);
  return { ...query, pending };
}

/** Everything that affects scheduling on these dates. */
export function useEntriesBetween(
  from: string,
  to: string,
  /** The entries open in the editor from here, which needs their notes. */
  editable: boolean,
) {
  const query = useAsyncQuery(
    from && to ? JSON.stringify([from, to]) : null,
    () =>
      loadSchedulingEntries({
        ...EVERYONE,
        start_date: from,
        end_date: to,
        ...(editable ? {} : { omit_notes: true as const }),
      }),
  );
  useOtherScreenChanges(query.reload);
  // Another range's entries would leave days looking free.
  return { ...query, data: query.stale ? null : query.data };
}

/** From the day before the first of these requests to the day after the last,
 * which is as far as the nights beside them reach. */
export function requestSpan(entries: readonly PtoEntry[]) {
  let from = "";
  let to = "";
  for (const entry of entries) {
    const last = lastTouchedDate(entry);
    if (!from || entry.start_date < from) from = entry.start_date;
    if (last > to) to = last;
  }
  return { from: moveDate(from, -1) || from, to: moveDate(to, 1) || to };
}

/** The shifts of these schedules, by schedule. */
export function useShifts(owners: readonly Schedule[]) {
  return useAsyncQuery<ReadonlyMap<string, readonly Assignment[]>>(
    owners.length
      ? JSON.stringify(owners.map((plan) => [plan.id, plan.revision]))
      : null,
    async () =>
      new Map(
        await Promise.all(
          owners.map(
            async (plan) =>
              [
                plan.id,
                readCommandResult(await listAssignments(plan.id)),
              ] as const,
          ),
        ),
      ),
  );
}
