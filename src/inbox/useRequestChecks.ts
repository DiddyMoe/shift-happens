import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { lastTouchedDate } from "../availability/intervalPreview";
import { onAppEvent } from "../lib/appEvents";
import type { AttentionSummary } from "../lib/attentionSignals";
import { listPto, type PtoData, type PtoEntry } from "../lib/availabilityPto";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import type { AffectedShift } from "./requestText";
import type { RequestRow } from "./useRequestDecisions";

/** Each waiting request needs its own check, so only the first ones get one. */
const CHECK_LIMIT = 12;

/** The same for every revision that asks for the same time. */
const requestKey = (entry: PtoEntry) =>
  [
    entry.id,
    entry.employee_id,
    entry.start_date,
    entry.end_date,
    entry.start_time,
    entry.end_time,
  ].join("|");

export async function affectedShifts(entry: PtoEntry) {
  const request: PtoData = {
    employee_id: entry.employee_id,
    start_date: entry.start_date,
    end_date: entry.end_date,
    is_full_day: entry.is_full_day,
    start_time: entry.start_time,
    end_time: entry.end_time,
    status: "requested",
    notes: null,
    active_status: entry.active_status,
  };
  const review = await desktopInvoke<{ shifts: readonly AffectedShift[] }>(
    "get_pto_impact",
    // Leaves out the replacement analysis, which this page doesn't show.
    { request, editedId: entry.id, countOnly: true },
  );
  return readCommandResult(review).shifts;
}

export interface RequestCheck {
  /** Null when the read failed. */
  readonly shifts: readonly AffectedShift[] | null;
  /** Approved time off around the listed requests, or null when it failed. */
  readonly approved: readonly PtoEntry[] | null;
}

/** For each request in `rows` that waits or was approved here, the shifts it
 * falls on and the time off already approved around it. */
export function useRequestChecks(
  summary: AttentionSummary,
  rows: readonly RequestRow[],
) {
  const [checks, setChecks] = useState<ReadonlyMap<string, RequestCheck>>(
    new Map(),
  );
  // A decision on one request leaves the others' shifts unchanged.
  const shiftReads = useRef(
    new Map<string, Promise<readonly AffectedShift[] | null>>(),
  );

  // A change that began before this page opened can still move shifts.
  useEffect(
    () =>
      onAppEvent("operation", ({ command, changesRecords, status }) => {
        if (
          changesRecords &&
          status === "success" &&
          command !== "update_pto_entry"
        )
          shiftReads.current.clear();
      }),
    [],
  );

  /** Approved past the limit, or before the check was done. They have left the
   * summary, but their shifts still have to be moved. */
  const approvedUnchecked = useEffectEvent(() =>
    rows.flatMap(({ entry, status }) =>
      status === "approved" && !checks.get(requestKey(entry))?.shifts
        ? [entry]
        : [],
    ),
  );

  // Depend on the whole summary: after a failed read it can hold the same
  // requests as before, and they still need checking again.
  useEffect(() => {
    const waiting = summary.pendingPto.map(({ entry }) => entry);
    const approvedHere = approvedUnchecked();
    const entries = [...waiting, ...approvedHere];
    if (!entries.length) return;
    let canceled = false;

    function shiftsFor(entry: PtoEntry) {
      const reads = shiftReads.current;
      const key = requestKey(entry);
      const known = reads.get(key);
      if (known) return known;
      const read = affectedShifts(entry).catch(() => {
        // The next refresh tries again.
        reads.delete(key);
        return null;
      });
      reads.set(key, read);
      return read;
    }

    async function load() {
      const last = entries.map(lastTouchedDate);
      const checked = [...waiting.slice(0, CHECK_LIMIT), ...approvedHere];
      const [approved, shifts] = await Promise.all([
        listPto(
          {
            omit_notes: true,
            employee_id: null,
            filter: "active",
            start_date: entries.reduce(
              (first, { start_date }) =>
                start_date < first ? start_date : first,
              entries[0]!.start_date,
            ),
            end_date: last.reduce((a, b) => (a > b ? a : b)),
          },
          "approved",
        )
          .then(readCommandResult)
          .catch(() => null),
        Promise.all(checked.map(shiftsFor)),
      ]);
      if (canceled) return;
      // A request decided here leaves the summary but stays on the page, so
      // what is known about it stays too.
      setChecks((current) => {
        const next = new Map(current);
        checked.forEach((entry, i) =>
          next.set(requestKey(entry), { shifts: shifts[i]!, approved }),
        );
        return next;
      });
    }

    void load();
    return () => {
      canceled = true;
    };
  }, [summary]);

  /** Undefined while the check runs. */
  const checkFor = useCallback(
    (entry: PtoEntry): RequestCheck | "skipped" | undefined =>
      checks.get(requestKey(entry)) ??
      (summary.pendingPto.findIndex((item) => item.entry.id === entry.id) >=
      CHECK_LIMIT
        ? "skipped"
        : undefined),
    [checks, summary],
  );
  /** Check a single request past CHECK_LIMIT on demand. */
  const checkNow = useCallback((entry: PtoEntry) => {
    const key = requestKey(entry);
    const pending = affectedShifts(entry).catch(() => null);
    shiftReads.current.set(key, pending);
    void Promise.all([
      pending,
      listPto(
        {
          omit_notes: true,
          employee_id: null,
          filter: "active",
          start_date: entry.start_date,
          end_date: lastTouchedDate(entry),
        },
        "approved",
      )
        .then(readCommandResult)
        .catch(() => null),
    ]).then(([shifts, approved]) => {
      setChecks((current) => {
        const next = new Map(current);
        next.set(key, { shifts, approved });
        return next;
      });
    });
  }, []);

  /** Reads the affected shifts again on the next refresh. */
  const recheck = useCallback(() => shiftReads.current.clear(), []);
  return { checkFor, checkNow, recheck };
}
