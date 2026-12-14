import { useMemo } from "react";
import {
  entryDatesInWindow,
  entryHoursOnDate,
} from "../availability/intervalPreview";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { loadSchedulingEntries } from "../lib/availabilityPto";

type CellGhost =
  | { kind: "pto-approved"; label: "PTO"; title: string }
  | { kind: "unavailable"; label: "Unavail"; title: string }
  | { kind: "pto-requested"; label: "PTO?"; title: string }
  | { kind: "available"; label: "Pref" | "Avail"; title: string };

export function useAvailabilityOverlay(
  enabled: boolean,
  visibleDateStrings: readonly string[],
) {
  const first = visibleDateStrings[0];
  const last = visibleDateStrings.at(-1);
  const key = enabled && first && last ? first + ":" + last : null;
  const overlay = useAsyncQuery(key, () =>
    loadSchedulingEntries({
      employee_id: null,
      filter: "active",
      start_date: first ?? null,
      end_date: last ?? null,
    }),
  );
  useOtherScreenChanges(overlay.reload);
  const overlayData =
    key && !overlay.loading && !overlay.stale && !overlay.error
      ? overlay.data
      : null;
  // Build lookup map of ghost availability/PTO badges by `${employeeId}|${date}`
  const ghostMap = useMemo(() => {
    const map = new Map<string, CellGhost>();
    if (!overlayData) return map;
    const priority = {
      "pto-approved": 4,
      unavailable: 3,
      "pto-requested": 2,
      available: 1,
    } as const;
    const put = (empId: string, date: string, next: CellGhost) => {
      const key = `${empId}|${date}`;
      const prev = map.get(key);
      if (!prev) map.set(key, next);
      else {
        const badge = priority[next.kind] > priority[prev.kind] ? next : prev;
        map.set(key, { ...badge, title: prev.title + "\n" + next.title });
      }
    };
    const datesFor = entryDatesInWindow(visibleDateStrings);
    for (const entry of overlayData.pto) {
      if (entry.status !== "approved" && entry.status !== "requested") continue;
      for (const d of datesFor(entry)) {
        const hours = entryHoursOnDate(entry, d);
        put(
          entry.employee_id,
          d,
          entry.status === "approved"
            ? {
                kind: "pto-approved",
                label: "PTO",
                title: `Approved PTO · ${hours}`,
              }
            : {
                kind: "pto-requested",
                label: "PTO?",
                title: `Requested PTO (pending) · ${hours}`,
              },
        );
      }
    }
    for (const entry of overlayData.availability) {
      const kind = entry.entry_type;
      for (const d of datesFor(entry)) {
        const hours = entryHoursOnDate(entry, d);
        if (kind === "hard_block" || kind === "unavailable") {
          put(entry.employee_id, d, {
            kind: "unavailable",
            label: "Unavail",
            title:
              (kind === "hard_block"
                ? "Hard block (cannot schedule)"
                : "Marked unavailable") +
              " · " +
              hours,
          });
        } else {
          put(entry.employee_id, d, {
            kind: "available",
            label: kind === "preferred" ? "Pref" : "Avail",
            title:
              (kind === "preferred"
                ? "Preferred availability"
                : "Explicitly available") +
              " · " +
              hours,
          });
        }
      }
    }
    return map;
  }, [overlayData, visibleDateStrings]);

  return { ...overlay, ghostMap };
}
