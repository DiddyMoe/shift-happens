import { useMemo } from "react";
import { employeeLabel, isOpen, positionLabel } from "../lib/board";
import type { Assignment } from "../lib/schedules";
import type { BoardView } from "./useBoardPreferences";
import type { useBoardRows } from "./useBoardRows";

type BoardRow = ReturnType<typeof useBoardRows>["rows"][number];

const noDates: ReadonlyMap<string, Assignment[]> = new Map();
const noShifts: readonly Assignment[] = [];

/**
 * Puts the neighboring schedules' shifts beside the board's rows. Someone who
 * only works there gets a row of their own at the end, unless a filter is on.
 * A filter for exactly one person still adds theirs.
 */
export function useBesideRows(
  rows: readonly BoardRow[],
  assignments: readonly Assignment[],
  view: BoardView,
  /** The days in view, first and last. */
  first: string | undefined,
  last: string | undefined,
  filtered: boolean,
  /** The one row that a filter still lets in. */
  onlyKey: string | null = null,
) {
  const beside = useMemo(() => {
    const map = new Map<string, Map<string, Assignment[]>>();
    if (!first || !last) return map;
    for (const a of assignments) {
      if (a.schedule_date < first || a.schedule_date > last) continue;
      const key =
        view === "positions"
          ? a.shift_position_id
          : isOpen(a)
            ? "open"
            : a.assigned_employee_id;
      if (!key) continue;
      const byDate = map.get(key) ?? new Map<string, Assignment[]>();
      map.set(key, byDate);
      const shifts = byDate.get(a.schedule_date);
      if (shifts) shifts.push(a);
      else byDate.set(a.schedule_date, [a]);
    }
    return map;
  }, [assignments, view, first, last]);
  const shown = useMemo(() => {
    if ((filtered && !onlyKey) || !beside.size) return rows;
    const known = new Set(rows.map((row) => row.key));
    const extra: BoardRow[] = [];
    for (const [key, byDate] of beside) {
      const shift = byDate.values().next().value?.[0];
      if (known.has(key) || !shift || (filtered && key !== onlyKey)) continue;
      const row: BoardRow = {
        key,
        label:
          key === "open"
            ? "Open shifts"
            : view === "positions"
              ? positionLabel(shift)
              : employeeLabel(shift),
        open: key === "open",
        items: noShifts,
        weekItems: noShifts,
        byDate: noDates as BoardRow["byDate"],
        allByDate: noDates as BoardRow["allByDate"],
      };
      if (row.open) extra.unshift(row);
      else extra.push(row);
    }
    if (!extra.length) return rows;
    return extra[0]!.open
      ? [extra[0]!, ...rows, ...extra.slice(1)]
      : [...rows, ...extra];
  }, [rows, beside, view, filtered, onlyKey]);
  return { rows: shown, beside };
}
