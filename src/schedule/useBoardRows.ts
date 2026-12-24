import { useMemo, useState } from "react";
import {
  assignmentsInRange,
  type AssignmentIndex,
  isOpen,
  positionLabel,
} from "../lib/board";
import type { Assignment } from "../lib/schedules";
import { textSearchKey } from "../lib/text";
import type { BoardQuickFilter, BoardView } from "./useBoardPreferences";

const sortKey = (text: string) => text.normalize("NFC").toLowerCase();

interface Row {
  key: string;
  label: string;
  positionSearch?: string;
  copyNames?: ReadonlySet<string> | undefined;
  open: boolean;
  items: readonly Assignment[];
}

function compareLabels(x: Row, y: Row) {
  const a = sortKey(x.label);
  const b = sortKey(y.label);
  return a < b ? -1 : a > b ? 1 : x.key < y.key ? -1 : x.key > y.key ? 1 : 0;
}

function staffRows(roster: AssignmentIndex): Row[] {
  // Zero-shift staff must remain available as drop targets.
  const rows = Array.from(roster.employeeNames, ([key, label]) => ({
    key,
    label,
    copyNames: roster.copyNames.get(key),
    open: false,
    items: roster.byPerson.get(key) ?? [],
  }));
  return [
    { key: "open", label: "Open shifts", open: true, items: roster.openRows },
    ...rows.sort(compareLabels),
  ];
}

interface PositionRow extends Row {
  order: number;
  items: Assignment[];
}

function positionRows(
  assignments: readonly Assignment[],
  positionRank: (id: string) => number,
): Row[] {
  const positions = new Map<string, PositionRow>();
  for (const a of assignments) {
    const key = a.shift_position_id;
    const row = positions.get(key);
    if (row) {
      row.order = Math.min(row.order, a.coverage_sort_order_snapshot);
      row.items.push(a);
    } else {
      positions.set(key, {
        key,
        label: positionLabel(a),
        // A short display label can hide the full name used in setup.
        positionSearch: textSearchKey(
          a.position_name_snapshot + "\n" + (a.position_display_snapshot ?? ""),
        ),
        open: false,
        order: a.coverage_sort_order_snapshot,
        items: [a],
      });
    }
  }
  return [...positions.values()].sort(
    (a, b) =>
      positionRank(a.key) - positionRank(b.key) ||
      a.order - b.order ||
      compareLabels(a, b),
  );
}

export function useBoardRows({
  view,
  positionRank,
  roster,
  firstVisible,
  lastVisible,
  selectedId,
  sourceKey,
  targetKey,
  issueDetails,
  showDropTargets,
  canOpen,
  quickFilter: selectedFilter,
  hideEmpty,
  keepOrder,
  keepOpenRow,
  keepRows,
}: {
  view: BoardView;
  positionRank: (id: string) => number;
  roster: AssignmentIndex;
  firstVisible: string | undefined;
  lastVisible: string | undefined;
  selectedId: string;
  sourceKey: string | null;
  targetKey: string | undefined;
  issueDetails: ReadonlyMap<string, unknown> | undefined;
  showDropTargets: boolean;
  canOpen: boolean;
  quickFilter: BoardQuickFilter;
  hideEmpty: boolean;
  /** Everyone fits, so a proposal need not pull its two rows to the top. */
  keepOrder: boolean;
  /** Show the open row even when this schedule has no open shift. */
  keepOpenRow: boolean;
  /** Keys of rows that no filter hides, or takes a shift out of. */
  keepRows?: ReadonlySet<string> | null | undefined;
}) {
  // An invalidated check has no findings to filter yet. Keep the board
  // usable even when a large schedule requires a manual recheck.
  const quickFilter =
    selectedFilter === "issues" && !issueDetails ? "all" : selectedFilter;
  const [filter, setFilter] = useState<
    string | { employeeId: string; displayName: string }
  >("");
  const filterText = typeof filter === "string" ? filter : filter.displayName;
  const exactStaffId = typeof filter === "string" ? null : filter.employeeId;

  const boardRows = useMemo(() => {
    if (view === "employees") return staffRows(roster);
    if (view === "positions") return positionRows(roster.rows, positionRank);
    return [];
  }, [roster, view, positionRank]);

  // Keyboard selection, filtering and replacement previews only need the
  // visible window. Rebuild it when the page or assignments change.
  const windowRows = useMemo(() => {
    return boardRows.map((row) => {
      const weekItems = assignmentsInRange(
        row.items,
        firstVisible,
        lastVisible,
      );
      const byDate = new Map<string, Assignment[]>();
      for (const item of weekItems) {
        const group = byDate.get(item.schedule_date);
        if (group) group.push(item);
        else byDate.set(item.schedule_date, [item]);
      }
      for (const group of byDate.values())
        group.sort((a, b) =>
          a.actual_start_datetime !== b.actual_start_datetime
            ? a.actual_start_datetime < b.actual_start_datetime
              ? -1
              : 1
            : a.coverage_sort_order_snapshot !== b.coverage_sort_order_snapshot
              ? a.coverage_sort_order_snapshot - b.coverage_sort_order_snapshot
              : a.coverage_slot_index_snapshot - b.coverage_slot_index_snapshot,
        );
      // A filter can hide a shift without freeing the employee's day.
      // Keep the original map for availability badges on empty cells.
      return { ...row, weekItems, byDate, allByDate: byDate };
    });
  }, [boardRows, firstVisible, lastVisible]);

  // Open-only hides every employee. During a drag reveal the matching staff
  // and their actual shifts so occupied cells don't look like free time.
  const quickRows = useMemo(() => {
    const matchesQuick = (a: Assignment) => {
      if (quickFilter === "open") return isOpen(a);
      if (quickFilter === "issues") return Boolean(issueDetails?.has(a.id));
      return true;
    };
    if (showDropTargets || quickFilter === "all") return windowRows;
    const include = (a: Assignment) => a.id === selectedId || matchesQuick(a);
    return windowRows.map((row) => {
      if (keepRows?.has(row.key) || row.weekItems.every(include)) return row;
      const byDate = new Map<string, Assignment[]>();
      const weekItems: Assignment[] = [];
      for (const [date, group] of row.byDate) {
        const shown = group.filter(include);
        if (shown.length) {
          byDate.set(date, shown);
          for (const item of shown) weekItems.push(item);
        }
      }
      return { ...row, weekItems, byDate };
    });
  }, [
    windowRows,
    showDropTargets,
    selectedId,
    quickFilter,
    issueDetails,
    keepRows,
  ]);

  const matchingStaff = useMemo(
    () =>
      view !== "positions" && !exactStaffId
        ? roster.findRosterIds(filterText)
        : null,
    [view, exactStaffId, filterText, roster],
  );
  const filteredRows = useMemo(() => {
    const query = textSearchKey(filterText.trim());
    return quickRows.filter((row) => {
      // A full schedule still needs a target for reopening its first shift.
      if (row.open && !row.items.length)
        return keepOpenRow || (showDropTargets && canOpen);
      if (keepRows?.has(row.key)) return true;
      if (selectedId && row.weekItems.some((a) => a.id === selectedId))
        return true;
      if (
        !showDropTargets &&
        (hideEmpty || quickFilter !== "all") &&
        row.weekItems.length === 0
      )
        return false;
      if (exactStaffId) return row.open || row.key === exactStaffId;
      if (
        query &&
        !row.open &&
        !matchingStaff?.has(row.key) &&
        !row.positionSearch?.includes(query)
      )
        return false;
      return true;
    });
  }, [
    quickRows,
    showDropTargets,
    canOpen,
    filterText,
    exactStaffId,
    matchingStaff,
    hideEmpty,
    selectedId,
    quickFilter,
    keepOpenRow,
    keepRows,
  ]);

  // Candidate hover changes only the two pinned rows. Show their complete
  // days without sorting or re-filtering every shift for each preview.
  const rows = useMemo(() => {
    if (!sourceKey && !targetKey) return filteredRows;
    if (
      keepOrder &&
      quickFilter === "all" &&
      [sourceKey, targetKey].every(
        (key) => !key || filteredRows.some((row) => row.key === key),
      )
    )
      return filteredRows;
    const pinned = [];
    const source = windowRows.find((row) => row.key === sourceKey);
    const target = windowRows.find((row) => row.key === targetKey);
    if (source) pinned.push(source);
    if (target && target !== source) pinned.push(target);
    for (const row of filteredRows) {
      if (row.key !== sourceKey && row.key !== targetKey) pinned.push(row);
    }
    return pinned;
  }, [windowRows, filteredRows, sourceKey, targetKey, keepOrder, quickFilter]);

  return {
    rows,
    matchingStaff,
    filterText,
    /** Set while the filter is one person, not a text. */
    exactStaffId,
    setFilter,
  };
}
