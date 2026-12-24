import { useAsyncQuery } from "../hooks/useCommandQuery";
import { readCommandResult } from "../lib/ipc";
import { listAssignments, type Schedule } from "../lib/schedules";
import type { ShiftCount } from "./yearPlan";

/** Open and total shifts of each schedule on screen. A schedule that can't be
 * read is left out, so its row says nothing about open shifts. */
export function useShiftCounts(schedules: readonly Schedule[]) {
  const key = schedules.map((s) => `${s.id}:${s.revision}`).join(" ");
  return useAsyncQuery(key || null, async () => {
    const counts = new Map<string, ShiftCount>();
    // One at a time: a year of schedules is several thousand shifts.
    for (const schedule of schedules) {
      try {
        const rows = readCommandResult(await listAssignments(schedule.id));
        counts.set(schedule.id, {
          open: rows.filter((row) => row.open_shift).length,
          total: rows.length,
        });
      } catch {
        // Left out.
      }
    }
    return counts;
  });
}
