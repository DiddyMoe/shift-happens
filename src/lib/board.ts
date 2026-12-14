import type { Employee } from "./employees";
import type { Assignment } from "./schedules";

export const positionLabel = (a: Assignment) =>
  a.position_display_snapshot ?? a.position_name_snapshot;
export const employeeLabel = (a: Assignment) =>
  a.roster_label ??
  a.employee_display_name_snapshot ??
  ([a.employee_first_name_snapshot, a.employee_last_name_snapshot]
    .filter(Boolean)
    .join(" ") ||
    "Assigned employee");
/** HHMM–HHMM, the clock span printed on a shift magnet. */
export const shiftClock = (a: Assignment) =>
  `${a.shift_start_snapshot}–${a.shift_end_snapshot}`;
export const isOpen = (a: Assignment) =>
  a.open_shift || !a.assigned_employee_id;

// list_schedule_assignments orders by schedule_date. Grouping into rows and
// replacing edited slots preserve that order, including all slots on a date.
export function assignmentsInRange(
  items: readonly Assignment[],
  first: string | undefined,
  last: string | undefined,
) {
  if (!first || !last || !items.length) return [];
  const start = items[0]!.schedule_date;
  const end = items[items.length - 1]!.schedule_date;
  if (end < first || start > last) return [];
  if (start >= first && end <= last) return items;
  function boundary(date: string, after: boolean) {
    let low = 0,
      high = items.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const day = items[mid]!.schedule_date;
      if (day < date || (after && day === date)) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  return items.slice(boundary(first, false), boundary(last, true));
}

/** Index the labeled rows once per schedule revision, preserving slot order. */
export function indexAssignments(
  rows: readonly Assignment[],
  employees: readonly Employee[],
) {
  const employeeNames = new Map(employees.map((e) => [e.id, e.display_name]));
  const index = new Map<string, number>();
  const byPerson = new Map<string, Assignment[]>();
  const openRows: Assignment[] = [];
  rows.forEach((assignment, i) => {
    index.set(assignment.id, i);
    const id = assignment.assigned_employee_id;
    if (assignment.open_shift || !id) {
      openRows.push(assignment);
      return;
    }
    // Retain captured names for staff no longer on the active list.
    if (!employeeNames.has(id))
      employeeNames.set(id, employeeLabel(assignment));
    const shifts = byPerson.get(id);
    if (shifts) shifts.push(assignment);
    else byPerson.set(id, [assignment]);
  });
  const indexOf = (id: string) => index.get(id) ?? -1;
  return {
    rows,
    openRows,
    byPerson,
    employeeNames,
    indexOf,
    get: (id: string) => rows[indexOf(id)],
  };
}

export type AssignmentIndex = ReturnType<typeof indexAssignments>;

export function initials(label: string) {
  const words = label.replace(/ #\d+$/u, "").match(/[\p{L}\d]+/gu) ?? [];
  return (
    (words[0]?.[0] ?? "") +
    (words.length > 1 ? (words.at(-1)?.[0] ?? "") : (words[0]?.[1] ?? ""))
  ).toUpperCase();
}

export function shortPositionCode(a: Assignment) {
  const label = positionLabel(a).trim();
  const parts = label.match(/[\p{L}\d]+/gu) ?? [];
  if (/^(midnight|night)\b/i.test(label)) return "N";
  if (/^ortho.*\bor\b/i.test(label)) return "OR";
  if (parts.length <= 1)
    return label.slice(0, /^\w\d\d$/.test(label) ? 3 : 2).toUpperCase();
  const number = parts.at(-1);
  return number && /^\d+$/.test(number)
    ? (label[0] + number).toUpperCase()
    : initials(parts.join(" "));
}

export function boardShiftClock(a: Assignment, compact = false) {
  const clock = compact
    ? shiftClock(a)
    : shiftClock(a).replace(/(\d\d)(\d\d)/g, "$1:$2");
  return (
    (a.coverage_start_offset_snapshot === 1 ? "+1d " : "") +
    clock +
    (a.coverage_end_offset_snapshot > a.coverage_start_offset_snapshot
      ? "⁺¹"
      : "")
  );
}
