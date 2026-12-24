import { shortMonths } from "./calendar";
import type { Employee } from "./employees";
import type { Assignment } from "./schedules";
import { staffIdSearchIndex, staffLabels, staffNameKey } from "./staffLabels";

type PositionSnapshot = Pick<
  Assignment,
  | "position_seed_key_snapshot"
  | "position_display_snapshot"
  | "position_name_snapshot"
>;
/** The department schedule's codes for the built-in long position names
 * (migration 0018). Shifts made before a position had its code stored none. */
const builtInCodes = new Map<
  string,
  { names: readonly string[]; code: string }
>([
  ["position_buyer", { names: ["Buyer"], code: "B" }],
  [
    "position_midnight_night_shift",
    { names: ["Midnight", "Midnight / Night Shift"], code: "M" },
  ],
  ["position_project", { names: ["Project"], code: "P" }],
  ["position_ortho_or", { names: ["ORTHO & OR"], code: "OR" }],
]);
export function positionLabel(a: PositionSnapshot) {
  const builtIn = builtInCodes.get(a.position_seed_key_snapshot ?? "");
  // A built-in position the manager has renamed keeps its own wording.
  return (
    a.position_display_snapshot ??
    (builtIn?.names.includes(a.position_name_snapshot)
      ? builtIn.code
      : a.position_name_snapshot)
  );
}
export const slotLabel = (position: string, index: number, count: number) =>
  count > 1 ? `${position} · Slot ${index} of ${count}` : position;
export const positionWithSlot = (
  a: PositionSnapshot &
    Pick<
      Assignment,
      "coverage_required_count_snapshot" | "coverage_slot_index_snapshot"
    >,
) =>
  slotLabel(
    positionLabel(a),
    a.coverage_slot_index_snapshot,
    a.coverage_required_count_snapshot,
  );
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
/** Whether a batch lock, unlock, or mark-open would change this shift. */
export function batchEditApplies(
  kind: "lock" | "unlock" | "open",
  a: Pick<Assignment, "locked" | "open_shift">,
) {
  if (kind === "lock") return !a.locked;
  if (kind === "unlock") return a.locked;
  return !a.locked && !a.open_shift;
}
/** "Jul 6–12", or "Jun 29–Jul 5" when the week spans two months. */
export function weekSpanLabel(first: string, last: string) {
  const firstMonth = shortMonths[Number(first.slice(5, 7)) - 1] ?? "";
  const lastMonth = shortMonths[Number(last.slice(5, 7)) - 1] ?? "";
  const firstDay = Number(first.slice(8, 10));
  const lastDay = Number(last.slice(8, 10));
  return first.slice(0, 7) === last.slice(0, 7)
    ? `${firstMonth} ${firstDay}–${lastDay}`
    : `${firstMonth} ${firstDay}–${lastMonth} ${lastDay}`;
}
/** "Jul 6 – 12" or "Jul 27 – Aug 2", for headings with room around the dash. */
export function dateSpanLabel(first: string, last: string) {
  const month = (date: string) =>
    shortMonths[Number(date.slice(5, 7)) - 1] ?? "";
  const start = `${month(first)} ${Number(first.slice(8, 10))}`;
  if (first === last) return start;
  const end = Number(last.slice(8, 10));
  return first.slice(0, 7) === last.slice(0, 7)
    ? `${start} – ${end}`
    : `${start} – ${month(last)} ${end}`;
}
/** "Wk 3 · Jul 6–12". A week outside the schedule has no number. */
export function weekLabel(week: number | null, first: string, last: string) {
  const span = weekSpanLabel(first, last);
  return week === null ? span : `Wk ${week} · ${span}`;
}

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

export interface AssignmentIndex {
  readonly rows: readonly Assignment[];
  readonly openRows: readonly Assignment[];
  readonly byPerson: ReadonlyMap<string, readonly Assignment[]>;
  /** The same people's shifts in the week before the plan and the week after
   * it, from other schedules. Only for `shiftsForRest`. */
  readonly beside: ReadonlyMap<string, readonly Assignment[]>;
  readonly employeesById: ReadonlyMap<string, Employee>;
  /** Active staff (including those with no shifts), then former staff with shifts. */
  readonly employeeNames: ReadonlyMap<string, string>;
  /** Printed names for staff whose documents differ from the board label. */
  readonly copyNames: ReadonlyMap<string, ReadonlySet<string>>;
  readonly label: (id: string, display: string) => string;
  readonly findStaffIds: (search: string) => ReadonlySet<string> | null;
  readonly findRosterIds: (search: string) => ReadonlySet<string> | null;
  readonly indexOf: (id: string) => number;
  readonly get: (id: string) => Assignment | undefined;
}

export function shiftsByPerson(rows: readonly Assignment[]) {
  const byPerson = new Map<string, Assignment[]>();
  for (const row of rows) {
    const id = isOpen(row) ? null : row.assigned_employee_id;
    if (!id) continue;
    const shifts = byPerson.get(id);
    if (shifts) shifts.push(row);
    else byPerson.set(id, [row]);
  }
  return byPerson;
}

/** Everything that decides how much rest a person has: their shifts in the
 * plan and right next to it. */
export const shiftsForRest = (
  { byPerson, beside }: Pick<AssignmentIndex, "byPerson" | "beside">,
  employeeId: string,
): readonly Assignment[] => [
  ...(byPerson.get(employeeId) ?? []),
  ...(beside.get(employeeId) ?? []),
];

/** Resolve names across the whole plan before grouping or filtering shifts.
 * Keep the original slot order in each group for assignmentsInRange. */
export function indexAssignments(
  assignments: readonly Assignment[],
  activeEmployees: readonly Employee[],
  assignmentsBeside: readonly Assignment[],
): AssignmentIndex {
  const labels = staffLabels(activeEmployees, assignments);
  const rows = labels.assignments(assignments, true);
  const employees = labels.employees();
  const employeesById = new Map<string, Employee>();
  const employeeNames = new Map<string, string>();
  for (const employee of employees) {
    employeesById.set(employee.id, employee);
    employeeNames.set(employee.id, employee.display_name);
  }
  const copyNames = new Map<string, Set<string>>();
  const capturedNames = new Map<string, Set<string>>();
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
    // A staff copy uses the captured name, even after a profile was renamed.
    const printed =
      assignment.staff_copy_label ?? assignment.employee_display_name_snapshot;
    // The active directory can lack former staff or a name used on an
    // earlier shift. Keep these aliases out of the candidate picker.
    const employee = employeesById.get(id);
    const shown = employeeLabel(assignment);
    if (
      !employee ||
      employee.display_name !== shown ||
      employee.first_name !== assignment.employee_first_name_snapshot ||
      employee.last_name !== assignment.employee_last_name_snapshot
    ) {
      const fullName = [
        assignment.employee_first_name_snapshot,
        assignment.employee_last_name_snapshot,
      ]
        .filter(Boolean)
        .join(" ");
      const names = capturedNames.get(id) ?? new Set<string>();
      if (fullName) names.add(fullName);
      // A renamed employee's magnet can differ from both the directory
      // entry and the numbered name on the staff copy.
      names.add(shown);
      capturedNames.set(id, names);
    }
    if (printed) {
      const names = copyNames.get(id);
      if (names) names.add(printed);
      else copyNames.set(id, new Set([printed]));
    }
    const shifts = byPerson.get(id);
    if (shifts) shifts.push(assignment);
    else byPerson.set(id, [assignment]);
  });
  for (const [id, names] of copyNames) {
    const label = employeeNames.get(id);
    if (label && names.size === 1 && names.has(label)) copyNames.delete(id);
  }
  const indexOf = (id: string) => index.get(id) ?? -1;
  const findStaffIds = staffIdSearchIndex(employees);
  for (const [id, names] of copyNames) {
    const captured = capturedNames.get(id) ?? new Set<string>();
    for (const name of names) captured.add(name);
    capturedNames.set(id, captured);
  }
  const aliases = Array.from(capturedNames, ([id, names]) => ({
    id,
    names: Array.from(names, staffNameKey),
  }));
  return {
    rows,
    openRows,
    byPerson,
    beside: shiftsByPerson(assignmentsBeside),
    employeesById,
    employeeNames,
    copyNames,
    label: labels.label,
    findStaffIds,
    findRosterIds(search) {
      const matches = findStaffIds(search);
      if (matches && aliases.length) {
        const query = staffNameKey(search);
        for (const { id, names } of aliases)
          if (names.some((name) => name.includes(query))) matches.add(id);
      }
      return matches;
    },
    indexOf,
    get: (id: string) => rows[indexOf(id)],
  };
}

export function initials(label: string) {
  const words =
    label
      .normalize("NFC")
      .replace(/ #\d+$/u, "")
      .match(/[\p{L}\d]+/gu) ?? [];
  const [first = "", second = ""] = words[0] ?? "";
  const [last = ""] = words.at(-1) ?? "";
  return (first + (words.length > 1 ? last : second)).toUpperCase();
}

export function shortPositionCode(a: Assignment) {
  const label = positionLabel(a).trim().normalize("NFC");
  const parts = label.match(/[\p{L}\d]+/gu) ?? [];
  const [first = "", second = ""] = label;
  if (parts.length <= 1)
    return (/^\w\d\d$/.test(label) ? label : first + second).toUpperCase();
  const number = parts.at(-1);
  return number && /^\d+$/.test(number)
    ? (first + number).toUpperCase()
    : initials(parts.join(" "));
}

/** "1900–0700⁺¹". The older layouts' larger magnets print it with colons. */
export function boardShiftClock(a: Assignment, withColons = false) {
  const clock = withColons
    ? shiftClock(a).replace(/(\d\d)(\d\d)/g, "$1:$2")
    : shiftClock(a);
  return (
    (a.coverage_start_offset_snapshot === 1 ? "+1d " : "") +
    clock +
    (a.coverage_end_offset_snapshot > a.coverage_start_offset_snapshot
      ? "⁺¹"
      : "")
  );
}
