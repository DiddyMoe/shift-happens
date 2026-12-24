import { useCallback, useState, type KeyboardEvent } from "react";
import type { Employee } from "../lib/employees";

interface Cursor {
  employee: string;
  /** The focused date, or null on the staff name at the start of the row. */
  date: string | null;
  /** Where a Shift-selected range starts; null with the date. */
  anchor: string | null;
}

/** The entries that cover a day. A bar is a button in its first day's cell, so
 * it can start in an earlier cell of the row. */
function barsOn(row: HTMLTableRowElement, column: number) {
  return [...row.querySelectorAll<HTMLElement>("button[data-from]")].filter(
    ({ dataset }) =>
      Number(dataset.from) <= column && column <= Number(dataset.to),
  );
}

export function useTimelineKeys(
  staff: readonly Employee[],
  days: readonly { date: string }[],
  create: (employee: string, from: string, to: string) => void,
) {
  const [cursor, setCursor] = useState<Cursor | null>(null);
  // Forget a selection once the window or staff filter removes it. Otherwise
  // returning to the grid can silently restore a multi-day entry on Enter.
  if (
    cursor &&
    (!staff.some((e) => e.id === cursor.employee) ||
      (cursor.date !== null &&
        (!days.some((d) => d.date === cursor.date) ||
          !days.some((d) => d.date === cursor.anchor))))
  )
    setCursor(null);
  const active = cursor ?? {
    employee: staff[0]?.id,
    date: days[0]?.date,
    anchor: days[0]?.date,
  };
  const range =
    active.date &&
    active.anchor &&
    active.anchor !== active.date &&
    active.employee
      ? {
          employeeId: active.employee,
          anchorDate: active.anchor,
          hoverDate: active.date,
        }
      : null;
  const select = useCallback((employee: string, date: string | null) => {
    setCursor({ employee, date, anchor: date });
  }, []);
  function navigate(e: KeyboardEvent<HTMLTableSectionElement>) {
    if (e.altKey || e.metaKey || !(e.target instanceof Element)) return;
    const cell = e.target.closest("td, th");
    const rowElement = cell?.parentElement;
    if (
      !(cell instanceof HTMLTableCellElement) ||
      !(rowElement instanceof HTMLTableRowElement)
    )
      return;
    const r = rowElement.sectionRowIndex;
    // Dates start at column 0; the staff name before them is column -1.
    const c = cell.cellIndex - 1;
    if (c >= 0 && e.target !== cell) {
      // Back to the day the bar was reached from, which can be a later one.
      const day =
        active.employee === staff[r]?.id
          ? days.findIndex((d) => d.date === active.date)
          : -1;
      const column = day < 0 ? c : day;
      if (e.key === "Escape" || e.key === "F2") {
        e.preventDefault();
        rowElement.cells[column + 1]?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const buttons = barsOn(rowElement, column);
        const n = buttons.indexOf(e.target as HTMLElement);
        buttons[
          (n + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) %
            buttons.length
        ]?.focus();
      }
      return;
    }
    const employee = staff[r]?.id,
      date = c < 0 ? null : days[c]?.date;
    if (!employee || date === undefined) return;
    let row = r,
      col = c;
    switch (e.key) {
      case "ArrowLeft":
        col--;
        break;
      case "ArrowRight":
        col++;
        break;
      case "ArrowDown":
        row++;
        break;
      case "ArrowUp":
        row--;
        break;
      case "Home":
        col = 0;
        if (e.ctrlKey) row = 0;
        break;
      case "End":
        col = days.length - 1;
        if (e.ctrlKey) row = staff.length - 1;
        break;
      case "Escape":
        if (date === null) return;
        e.preventDefault();
        select(employee, date);
        return;
      case "F2":
        if (date === null) return;
        e.preventDefault();
        barsOn(rowElement, c)[0]?.focus();
        return;
      case "Enter":
        // On the staff name, Enter follows its link.
        if (date === null) return;
        e.preventDefault();
        if (!e.repeat)
          create(
            employee,
            range?.employeeId === employee && range.hoverDate === date
              ? range.anchorDate
              : date,
            date,
          );
        select(employee, date);
        return;
      default:
        return;
    }
    e.preventDefault();
    const next = col === -1 ? null : days[col]?.date,
      person = staff[row]?.id;
    // Shift selects dates, so it never moves onto the staff name.
    if (
      next === undefined ||
      !person ||
      (next === null && e.shiftKey && date !== null)
    )
      return;
    const extend = e.shiftKey && row === r && date !== null && next !== null;
    const anchor =
      extend && active.employee === employee && active.date === date
        ? (active.anchor ?? date)
        : next;
    const rowElementAt = e.currentTarget.rows[row];
    if (next === null) {
      rowElementAt?.querySelector("a")?.focus({ preventScroll: true });
      // The name stays pinned at the left. Scrolling its row, which is wider
      // than the view, only changes the vertical position.
      rowElementAt?.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else {
      // Explicit scrolling respects the timeline's scroll padding for the
      // sticky staff column and date headers, even on a partially visible
      // cell.
      const target = rowElementAt?.cells[col + 1];
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    setCursor({ employee: person, date: next, anchor });
  }
  return { active, range, navigate, select };
}
