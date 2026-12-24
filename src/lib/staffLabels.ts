import type { Employee } from "./employees";
import type { Assignment } from "./schedules";
import { textSearchKey } from "./text";

type StaffName = Pick<
  Employee,
  "id" | "first_name" | "last_name" | "display_name"
>;
type NameSnapshot = Pick<
  Assignment,
  "assigned_employee_id" | "employee_display_name_snapshot"
> &
  Partial<
    Pick<
      Assignment,
      | "employee_first_name_snapshot"
      | "employee_last_name_snapshot"
      | "roster_label"
    >
  >;

export function staffNameKey(name: string) {
  return textSearchKey(name.trim().replace(/\s+/gu, " "));
}

/** Keep the original records for editing. Index both the label shown to
 * managers and the name on file, even when the label is a nickname. */
export function staffSearchIndex(
  staff: readonly Employee[],
  label: (id: string, display: string) => string = (_, name) => name,
) {
  const indexed = staff.map((employee) => {
    const { id, first_name, last_name, display_name } = employee;
    return {
      employee,
      display: staffNameKey(label(id, display_name)),
      full: staffNameKey(first_name + " " + last_name),
    };
  });
  return (search: string) => {
    const query = staffNameKey(search);
    return query
      ? indexed
          .filter(
            ({ display, full }) =>
              display.includes(query) || full.includes(query),
          )
          .map(({ employee }) => employee)
      : staff;
  };
}

/** Match a list of candidates or shifts without changing its ranking. */
export function staffIdSearchIndex(staff: readonly Employee[]) {
  const find = staffSearchIndex(staff);
  return (search: string) =>
    search.trim() ? new Set(find(search).map((e) => e.id)) : null;
}

/** Resolve names before filtering. A profile and its historical assignments
 * can have different display names. Count each identity once per name. */
export function staffLabels<T extends StaffName>(
  staff: readonly T[],
  ...rosters: (readonly NameSnapshot[])[]
) {
  return resolve(staff, rosters, false);
}

function resolve<T extends StaffName>(
  staff: readonly T[],
  rosters: (readonly NameSnapshot[])[],
  staffCopy: boolean,
) {
  const groups = new Map<string, Map<string, string>>();
  const normalized = new Map<string, string>();
  function add(
    id: string,
    name: string,
    first: string | null,
    last: string | null,
  ) {
    const display = normalized.get(name) ?? staffNameKey(name);
    normalized.set(name, display);
    const people = groups.get(display) ?? new Map<string, string>();
    if (people.has(id)) return;
    const full = staffCopy ? "" : [first, last].filter(Boolean).join(" ");
    const base =
      !full || staffNameKey(full) === display
        ? name
        : staffNameKey(full).startsWith(display + " ")
          ? full
          : name + " · " + full;
    people.set(id, base);
    groups.set(display, people);
  }
  for (const e of staff) add(e.id, e.display_name, e.first_name, e.last_name);
  for (const rows of rosters) {
    for (const a of rows) {
      // A review may merge already labelled board shifts with a second
      // roster. Reserve the names actually shown, including numbered ones.
      // Staff copies always use the captured spelling.
      const name =
        (!staffCopy && a.roster_label) || a.employee_display_name_snapshot;
      if (a.assigned_employee_id && name)
        add(
          a.assigned_employee_id,
          name,
          a.employee_first_name_snapshot ?? null,
          a.employee_last_name_snapshot ?? null,
        );
    }
  }

  // Reserve real names first. Number exact matches in stable identity order
  // within the roster without exposing database IDs or changing records.
  const reserved = new Set(groups.keys());
  for (const [display, people] of groups) {
    if (people.size === 1) {
      groups.delete(display);
      continue;
    }
    const counts = new Map<string, number>();
    for (const name of people.values()) {
      const base = staffNameKey(name);
      counts.set(base, (counts.get(base) ?? 0) + 1);
    }
    const sequence = new Map<string, number>();
    for (const id of [...people.keys()].sort()) {
      const name = people.get(id)!;
      const base = staffNameKey(name);
      if (counts.get(base)! > 1 || (base !== display && reserved.has(base))) {
        let n = (sequence.get(base) ?? 0) + 1;
        while (reserved.has(base + " #" + n)) n++;
        sequence.set(base, n);
        const suffix = " #" + n;
        // A staff copy appends the number to each shift's own spelling,
        // even if the employee changed capitalization during this roster.
        people.set(id, staffCopy ? suffix : name + suffix);
        reserved.add(base + suffix);
      } else reserved.add(base);
    }
  }
  function label(id: string, display: string) {
    if (!groups.size) return display;
    const value = groups
      .get(normalized.get(display) ?? staffNameKey(display))
      ?.get(id);
    if (value === undefined) return display;
    return staffCopy ? display + value : value;
  }
  function employees() {
    if (!groups.size) return staff;
    return staff.map((e) => {
      const name = label(e.id, e.display_name);
      return name === e.display_name ? e : { ...e, display_name: name };
    });
  }
  function assignments(rows: readonly Assignment[], withCopyNames = false) {
    if (!groups.size) return rows;
    // The exported roster only includes assigned identities and uses captured
    // display names. Mirror roster_labels.rs even after a live reassignment.
    const copy = withCopyNames ? resolve([], [rows], true) : null;
    return rows.map((a) => {
      const name = a.employee_display_name_snapshot;
      if (!name || !a.assigned_employee_id) return a;
      const shown = a.roster_label ?? name;
      const value = label(a.assigned_employee_id, shown);
      const printed = copy?.label(a.assigned_employee_id, name);
      if (printed && printed !== name)
        return { ...a, roster_label: value, staff_copy_label: printed };
      return shown === value ? a : { ...a, roster_label: value };
    });
  }
  return { label, employees, assignments };
}
