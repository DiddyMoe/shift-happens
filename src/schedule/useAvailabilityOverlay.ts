import { useEffect, useEffectEvent, useMemo } from "react";
import {
  entryDatesInWindow,
  entryHoursOnDate,
} from "../availability/intervalPreview";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { onAppEvent } from "../lib/appEvents";
import { loadSchedulingEntries } from "../lib/availabilityPto";

export type CellGhost =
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
      omit_notes: true,
      employee_id: null,
      filter: "active",
      start_date: first ?? null,
      end_date: last ?? null,
    }),
  );
  useOtherScreenChanges(overlay.reload);
  // Time off can also be typed in over the board itself.
  const reload = useEffectEvent(overlay.reload);
  useEffect(
    () =>
      onAppEvent("operation", ({ command, origin, status }) => {
        if (
          status === "success" &&
          origin === window.location.hash &&
          command.endsWith("_pto_entry") &&
          !command.startsWith("get_")
        )
          reload();
      }),
    [],
  );
  const overlayData = overlay.currentData;
  // Build lookup map of ghost availability/PTO badges by `${employeeId}|${date}`
  const ghostMap = useMemo(() => {
    const map = new Map<string, CellGhost>();
    if (!overlayData) return map;
    const priority = {
      PTO: 5,
      Unavail: 4,
      "PTO?": 3,
      Pref: 2,
      Avail: 1,
    } as const;
    const put = (empId: string, date: string, next: CellGhost) => {
      const key = `${empId}|${date}`;
      const prev = map.get(key);
      if (!prev) map.set(key, next);
      else {
        const badge = priority[next.label] > priority[prev.label] ? next : prev;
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
