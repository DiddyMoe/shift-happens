import { useCallback, useState, type KeyboardEvent } from "react";
import type { Employee } from "../lib/employees";

interface Cursor {
  employee: string;
  date: string;
  anchor: string;
}

export function useTimelineKeys(
  staff: readonly Employee[],
  days: readonly { date: string }[],
  create: (employee: string, from: string, to: string) => void,
) {
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const active =
    cursor &&
    staff.some((e) => e.id === cursor.employee) &&
    days.some((d) => d.date === cursor.date) &&
    days.some((d) => d.date === cursor.anchor)
      ? cursor
      : { employee: staff[0]?.id, date: days[0]?.date, anchor: days[0]?.date };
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
  const select = useCallback((employee: string, date: string) => {
    setCursor({ employee, date, anchor: date });
  }, []);
  function navigate(e: KeyboardEvent<HTMLTableSectionElement>) {
    if (e.altKey || e.metaKey || !(e.target instanceof Element)) return;
    const cell = e.target.closest("td");
    const rowElement = cell?.parentElement;
    if (!cell || !(rowElement instanceof HTMLTableRowElement)) return;
    const r = rowElement.sectionRowIndex;
    const c = cell.cellIndex - 1; // Staff name occupies the first column.
    if (c < 0) return;
    const buttons = Array.from(cell.querySelectorAll("button"));
    if (e.target !== cell) {
      if (e.key === "Escape" || e.key === "F2") {
        e.preventDefault();
        cell.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = buttons.indexOf(e.target as HTMLButtonElement);
        buttons[
          (n + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) %
            buttons.length
        ]?.focus();
      }
      return;
    }
    const employee = staff[r]?.id,
      date = days[c]?.date;
    if (!employee || !date) return;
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
        e.preventDefault();
        select(employee, date);
        return;
      case "F2":
        e.preventDefault();
        buttons[0]?.focus();
        return;
      case "Enter":
        e.preventDefault();
        if (!e.repeat)
          create(
            employee,
            range?.employeeId === employee ? range.anchorDate : date,
            date,
          );
        select(employee, date);
        return;
      default:
        return;
    }
    e.preventDefault();
    const next = days[col]?.date,
      person = staff[row]?.id;
    if (!next || !person) return;
    const extend = e.shiftKey && row === r;
    const anchor =
      extend && active.employee === employee && active.date === date
        ? (active.anchor ?? date)
        : next;
    cell.closest("table")?.tBodies[0]?.rows[row]?.cells[col + 1]?.focus();
    setCursor({ employee: person, date: next, anchor });
  }
  return { active, range, navigate, select };
}
