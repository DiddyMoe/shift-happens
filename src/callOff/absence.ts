import { employeeLabel, isOpen, type AssignmentIndex } from "../lib/board";
import { localToday, moveDate } from "../lib/localDate";
import {
  formatLocalDateTime,
  fromNativeDateTimeInput,
} from "../lib/localDateTime";
import { minutesClock } from "../lib/localTime";
import type { Assignment } from "../lib/schedules";

export type AbsencePreset = "shift" | "day" | "three_days" | "custom";

/** Who is out, for how long, and which of their shifts is being covered. */
export interface Absence {
  readonly person: string;
  readonly preset: AbsencePreset;
  /** Civil times as a datetime-local control holds them. */
  readonly from: string;
  readonly to: string;
  readonly shiftId: string;
  /** When that shift was chosen. It can be over since, or was already. */
  readonly chosenAt: string;
  /** Shifts already dealt with here. They stay listed once covered. */
  readonly handled: readonly string[];
}

/** Now as the database writes civil times. */
export function localNow(clock = new Date()): string {
  return `${localToday(clock)}T${minutesClock(clock.getHours() * 60 + clock.getMinutes())}:00`;
}

const byStart = (a: Assignment, b: Assignment) =>
  a.actual_start_datetime.localeCompare(b.actual_start_datetime);

/** Their name now, with the one on their shifts when that is another. */
export function personName(
  { employeeNames, byPerson }: AssignmentIndex,
  id: string,
): string {
  const [shift] = byPerson.get(id) ?? [];
  const onShifts = shift && employeeLabel(shift);
  const name = employeeNames.get(id) ?? onShifts ?? "This employee";
  return onShifts && onShifts !== name ? `${name} · ${onShifts}` : name;
}

/** Nobody has it, or it still has the name of the person who is out. */
export const needsCover = (shift: Assignment, person: string) =>
  isOpen(shift) || shift.assigned_employee_id === person;

export function absenceWindow({
  from,
  to,
}: Pick<Absence, "from" | "to">): { start: string; end: string } | null {
  const first = fromNativeDateTimeInput(from);
  const last = fromNativeDateTimeInput(to);
  if (!first.ok || !last.ok) return null;
  const start = formatLocalDateTime(first.value);
  const end = formatLocalDateTime(last.value);
  return start < end ? { start, end } : null;
}

/**
 * The shifts the absence touches, by the actual clock: a call-off follows real
 * hours, so a shift that starts after midnight counts on that day. Whole days
 * take the shifts that start in them, not the end of the night before.
 */
export function affectedShifts(
  absence: Absence,
  { byPerson, get }: Pick<AssignmentIndex, "byPerson" | "get">,
): readonly Assignment[] {
  const window = absenceWindow(absence);
  if (!window) return [];
  const wholeDays = absence.preset === "day" || absence.preset === "three_days";
  const shifts = new Map<string, Assignment>();
  for (const shift of byPerson.get(absence.person) ?? [])
    shifts.set(shift.id, shift);
  for (const id of [...absence.handled, absence.shiftId]) {
    const shift = get(id);
    if (shift) shifts.set(id, shift);
  }
  return [...shifts.values()]
    .filter(
      (a) =>
        a.actual_start_datetime < window.end &&
        (wholeDays
          ? a.actual_start_datetime >= window.start
          : a.actual_end_datetime > window.start),
    )
    .sort(byStart);
}

function presetTimes(preset: AbsencePreset, shift: Assignment) {
  if (preset === "day" || preset === "three_days") {
    // Midnight to midnight on the civil day the shift starts, the window that
    // a full day off blocks. The schedule date can be the day before.
    const day = shift.actual_start_datetime.slice(0, 10);
    return {
      from: `${day}T00:00`,
      to: `${moveDate(day, preset === "day" ? 1 : 3)}T00:00`,
    };
  }
  return {
    from: shift.actual_start_datetime.slice(0, 16),
    to: shift.actual_end_datetime.slice(0, 16),
  };
}

export function absenceFrom(
  shift: Assignment,
  person: string,
  preset: AbsencePreset = "shift",
): Absence {
  return {
    person,
    preset,
    ...presetTimes(preset, shift),
    shiftId: shift.id,
    chosenAt: localNow(),
    handled: [],
  };
}

/**
 * On to another of their shifts. One that was left open no longer has their
 * name on it, so it goes with the handled ones to stay listed.
 */
export function movedTo(absence: Absence, shiftId: string): Absence {
  const { shiftId: previous, handled } = absence;
  return {
    ...absence,
    shiftId,
    chosenAt: localNow(),
    handled:
      previous === shiftId || handled.includes(previous)
        ? handled
        : [...handled, previous],
  };
}

/** Someone's next shift that is not over yet, or else their last one. */
export function nextShift(
  shifts: readonly Assignment[] | undefined,
  now: string,
): Assignment | undefined {
  const sorted = [...(shifts ?? [])].sort(byStart);
  return sorted.find((a) => a.actual_end_datetime > now) ?? sorted.at(-1);
}

export type EntryNotice =
  | { readonly kind: "changed" }
  | { readonly kind: "no_shifts"; readonly person: string }
  | null;

/**
 * Where the call-off starts. A link names the shift, a staff row only the
 * person, and the button neither: that carries on with what was left open,
 * unless its shifts are over since.
 */
export function enterCallOff(
  roster: AssignmentIndex,
  remembered: Absence | null,
  shiftId: string,
  expected: string | null,
  now: string,
): { readonly absence: Absence | null; readonly notice: EntryNotice } {
  const resumed = (person: string | null, id = "") => {
    if (!remembered || (person !== null && remembered.person !== person))
      return null;
    const affected = affectedShifts(remembered, roster);
    const needed = affected.filter((a) => needsCover(a, remembered.person));
    if (!needed.length) return null;
    if (id)
      return affected.some((a) => a.id === id) ? movedTo(remembered, id) : null;
    const isComing = (a: Assignment) => a.actual_end_datetime > now;
    const shown =
      affected.find((a) => a.id === remembered.shiftId) ?? needed[0]!;
    const next = needed.find(isComing);
    if (person === null) {
      // One that was over when it was chosen is still the one that is meant.
      const wasOver = shown.actual_end_datetime <= remembered.chosenAt;
      if (isComing(shown) || wasOver) return remembered;
    } else if (
      // A staff row is about what is to come, and goes back if nothing is.
      next ? isComing(shown) : !roster.byPerson.get(person)?.some(isComing)
    )
      return movedTo(remembered, remembered.shiftId);
    return next ? movedTo(remembered, next.id) : null;
  };
  if (shiftId) {
    const shift = roster.get(shiftId);
    const person = shift?.assigned_employee_id;
    // Someone else can have covered it since the link was made.
    if (!shift || !person || (expected !== null && person !== expected))
      return { absence: null, notice: { kind: "changed" } };
    return {
      absence: resumed(person, shiftId) ?? absenceFrom(shift, person),
      notice: null,
    };
  }
  if (expected !== null) {
    const shift = nextShift(roster.byPerson.get(expected), now);
    // The board also lists staff with no shifts. Say so, rather than showing
    // someone else's.
    if (!shift)
      return {
        absence: null,
        notice: { kind: "no_shifts", person: expected },
      };
    return {
      absence: resumed(expected) ?? absenceFrom(shift, expected),
      notice: null,
    };
  }
  return { absence: resumed(null), notice: null };
}

export interface WorkingDay {
  readonly date: string;
  /** Started on an earlier day and still running. */
  readonly running: boolean;
  readonly shifts: readonly Assignment[];
}

/** Who can still call off: working now, then the next two days with staff. */
export function nextWorkingDays(
  rows: readonly Assignment[],
  now: string,
): readonly WorkingDay[] {
  const today = now.slice(0, 10);
  const running: Assignment[] = [];
  const days = new Map<string, Assignment[]>();
  let ahead = 0;
  let last: string | null = null;
  for (const row of rows) {
    if (isOpen(row)) continue;
    last = row.schedule_date;
    if (row.actual_end_datetime <= now) continue;
    const isEarlier = row.schedule_date < today;
    if (isEarlier && row.actual_start_datetime <= now) running.push(row);
    else {
      const day = days.get(row.schedule_date);
      if (day) day.push(row);
      // A night of yesterday can start after midnight. It is still to come,
      // and does not take the place of one of the two days.
      else if (isEarlier || ahead++ < 2) days.set(row.schedule_date, [row]);
      else break;
    }
  }
  const groups: WorkingDay[] = [];
  if (running.length)
    groups.push({
      date: running[0]!.schedule_date,
      running: true,
      shifts: running.sort(byStart),
    });
  for (const [date, shifts] of days)
    groups.push({ date, running: false, shifts: shifts.sort(byStart) });
  // The schedule is over. Its last day is the best guess.
  if (!groups.length && last !== null)
    groups.push({
      date: last,
      running: false,
      shifts: rows
        .filter((row) => row.schedule_date === last && !isOpen(row))
        .sort(byStart),
    });
  return groups;
}
