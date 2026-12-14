import { useMemo, useState } from "react";
import {
  assignmentsInRange,
  employeeLabel,
  isOpen,
  positionLabel,
} from "../lib/board";
import type { Employee } from "../lib/employees";
import type { Assignment } from "../lib/schedules";
import { staffSearchIndex } from "../lib/staffLabels";
import type { BoardView } from "./useBoardPreferences";

const sortKey = (text: string) => text.normalize("NFC").toLowerCase();

interface Row {
  key: string;
  label: string;
  copyNames?: Set<string>;
  open: boolean;
  order: number;
  items: Assignment[];
}

export function useBoardRows({
  view,
  assignments,
  activeEmployees,
  firstVisible,
  lastVisible,
  selectedId,
  sourceKey,
  targetKey,
  issueDetails,
  showDropTargets,
  canOpen,
}: {
  view: BoardView;
  assignments: readonly Assignment[];
  activeEmployees: readonly Employee[];
  firstVisible: string | undefined;
  lastVisible: string | undefined;
  selectedId: string;
  sourceKey: string | null;
  targetKey: string | undefined;
  issueDetails: ReadonlyMap<string, unknown> | undefined;
  showDropTargets: boolean;
  canOpen: boolean;
}) {
  const [selectedFilter, setQuickFilter] = useState<"all" | "open" | "issues">(
    "all",
  );
  // An invalidated check has no findings to filter yet. Keep the board
  // usable even when a large schedule requires a manual recheck.
  const quickFilter =
    selectedFilter === "issues" && !issueDetails ? "all" : selectedFilter;
  const [filter, setFilter] = useState<
    string | { employeeId: string; displayName: string }
  >("");
  const filterText = typeof filter === "string" ? filter : filter.displayName;
  const exactStaffId = typeof filter === "string" ? null : filter.employeeId;
  const [hideEmpty, setHideEmpty] = useState(false);

  const boardRows = useMemo(() => {
    if (view !== "employees" && view !== "positions") return [];
    const map = new Map<string, Row>();
    const openRow: Row = {
      key: "open",
      label: "Open shifts",
      open: true,
      order: -1,
      items: [],
    };
    if (view === "employees") {
      // Seed active employees so zero-shift staff are visible & droppable
      for (const e of activeEmployees) {
        map.set(e.id, {
          key: e.id,
          label: e.display_name,
          open: false,
          order: 0,
          items: [],
        });
      }
    }
    for (const a of assignments) {
      if (view === "employees" && isOpen(a)) {
        openRow.items.push(a);
        continue;
      }
      const key =
        view === "employees"
          ? (a.assigned_employee_id ?? "")
          : a.shift_position_id;
      const rowLabel =
        view === "employees" ? employeeLabel(a) : positionLabel(a);
      const row: Row = map.get(key) ?? {
        key,
        label: rowLabel,
        open: false,
        order: a.coverage_sort_order_snapshot,
        items: [],
      };
      row.order = Math.min(row.order, a.coverage_sort_order_snapshot);
      // The row uses today's profile. Staff documents use the name captured
      // on each shift, including names saved before a profile was renamed.
      if (view === "employees") {
        const printed = a.staff_copy_label ?? a.employee_display_name_snapshot;
        if (printed) (row.copyNames ??= new Set<string>()).add(printed);
      }
      row.items.push(a);
      map.set(key, row);
    }
    for (const row of map.values()) {
      if (row.copyNames?.size === 1 && row.copyNames.has(row.label))
        delete row.copyNames;
    }
    const sorted = [...map.values()].sort((x, y) => {
      if (view === "positions" && x.order !== y.order) return x.order - y.order;
      const a = sortKey(x.label);
      const b = sortKey(y.label);
      return a < b ? -1 : a > b ? 1 : x.key < y.key ? -1 : 1;
    });
    return view === "employees" ? [openRow, ...sorted] : sorted;
  }, [assignments, activeEmployees, view]);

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
    const priority = (key: string) =>
      key === sourceKey ? 0 : key === targetKey ? 1 : 2;
    const ordered =
      sourceKey || targetKey
        ? [...windowRows].sort((a, b) => priority(a.key) - priority(b.key))
        : windowRows;
    if (showDropTargets || quickFilter === "all") return ordered;
    return ordered.map((row) => {
      if (priority(row.key) < 2) return row;
      const include = (a: Assignment) => a.id === selectedId || matchesQuick(a);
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
    sourceKey,
    targetKey,
    quickFilter,
    issueDetails,
  ]);

  const findStaff = useMemo(
    () => staffSearchIndex(activeEmployees),
    [activeEmployees],
  );
  const matchingStaff = useMemo(
    () =>
      view !== "positions" && !exactStaffId && filterText.trim()
        ? new Set(findStaff(filterText).map((e) => e.id))
        : null,
    [view, exactStaffId, filterText, findStaff],
  );
  const rows = useMemo(() => {
    const query = filterText.trim().toLowerCase();
    return quickRows.filter((row) => {
      // A full schedule still needs a target for reopening its first shift.
      if (row.open && !row.items.length) return showDropTargets && canOpen;
      if (
        row.key === sourceKey ||
        row.key === targetKey ||
        (selectedId && row.weekItems.some((a) => a.id === selectedId))
      )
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
        !row.label.toLowerCase().includes(query) &&
        !Array.from(row.copyNames ?? []).some((name) =>
          name.toLowerCase().includes(query),
        )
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
    sourceKey,
    targetKey,
    quickFilter,
  ]);

  return {
    boardRows,
    rows,
    matchingStaff,
    filterText,
    exactStaffId,
    setFilter,
    quickFilter,
    setQuickFilter,
    hideEmpty,
    setHideEmpty,
  };
}
