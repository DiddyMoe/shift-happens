import { positionLabel } from "./board";
import { localDateOrdinal, parseLocalDate } from "./localDate";
import { wallClockMinutes } from "./localDateTime";
import type { Assignment } from "./schedules";

type Issues = ReadonlyMap<string, { severity: "error" | "warning" }>;
interface Interval {
  assignment: Assignment;
  start: number;
  end: number;
}
interface Bar extends Interval {
  leftPct: number;
  widthPct: number;
  track: number;
}
interface Lane {
  order: number;
  name: string;
  id: string;
  bars: Bar[];
  ends: number[];
}
interface Segment {
  start: number;
  end: number;
  required: number;
  validCovered: number;
  gap: {
    shift: Assignment;
    reason: "Blocked" | "Open" | "Double-booked";
  } | null;
}

/** Comparison needs only the total gap. Count open and blocked time in
 * full, then count each person's simultaneous shifts beyond the first.
 * Operational dates and coverage order do not imply actual start order. */
export function uncoveredMinutes(rows: readonly Assignment[], issues: Issues) {
  const staff = new Map<string, { start: number; end: number }[]>();
  let minutes = 0;
  for (const row of rows) {
    // list_schedule_assignments verifies these snapshots against both clocks.
    // Coverage includes the break, even when it is unpaid.
    const duration =
      row.shift_paid_minutes_snapshot + row.shift_lunch_minutes_snapshot;
    if (!Number.isInteger(duration) || duration <= 0 || duration >= 1440)
      return null;
    const id = row.assigned_employee_id;
    if (!id || row.open_shift || issues.get(row.id)?.severity === "error") {
      minutes += duration;
      continue;
    }
    const start = wallClockMinutes(row.actual_start_datetime);
    if (start === null) return null;
    const end = start + duration;
    const shifts = staff.get(id);
    if (shifts) shifts.push({ start, end });
    else staff.set(id, [{ start, end }]);
  }
  for (const shifts of staff.values()) {
    if (shifts.length < 2) continue;
    shifts.sort((a, b) => a.start - b.start);
    let latestEnd = -Infinity;
    for (const { start, end } of shifts) {
      if (start < latestEnd) minutes += Math.min(end, latestEnd) - start;
      latestEnd = Math.max(latestEnd, end);
    }
  }
  return minutes;
}

// Half-open intervals. At a handoff the ending shift no longer counts.
function computeCoverageSegments(
  date: string,
  intervals: readonly Interval[],
  neighbors: readonly Interval[],
  issues?: Issues,
) {
  const events = new Map<number, { add: Assignment[]; remove: Assignment[] }>();
  function event(at: number) {
    const entry = events.get(at) ?? { add: [], remove: [] };
    events.set(at, entry);
    return entry;
  }
  for (const group of [intervals, neighbors]) {
    for (const { start, end, assignment } of group) {
      event(start).add.push(assignment);
      event(end).remove.push(assignment);
    }
  }
  const bounds = [...events.keys()].sort((a, b) => a - b);
  const open = new Map<string, Assignment>();
  const blocked = new Map<string, Assignment>();
  const working = new Map<string, Map<string, Assignment>>();
  const overlaps = new Map<string, Assignment>();
  // Credit a simultaneous worker to the earlier operational date once.
  // A neighboring slot never adds to this day's required headcount.
  const earlier = new Map<string, number>();
  const later = new Map<string, number>();
  const countedEarlier = new Set<string>();
  const sharedWithNext = new Set<string>();
  let crossDayOverlap = false;
  let required = 0;
  const segments: Segment[] = [];
  // An employee can cover one position at a time, even if a manager
  // acknowledged a double shift. Keep one link to review each shortfall.
  function update(a: Assignment, add: boolean) {
    const id = a.assigned_employee_id;
    const local = a.schedule_date === date;
    if (local) required += add ? 1 : -1;
    const invalid = issues?.get(a.id)?.severity === "error";
    if (invalid || !id || a.open_shift) {
      const group = invalid ? blocked : open;
      if (add) group.set(a.id, a);
      else group.delete(a.id);
      return;
    }
    const shifts = working.get(id) ?? new Map<string, Assignment>();
    if (local) {
      if (add) shifts.set(a.id, a);
      else shifts.delete(a.id);
      if (shifts.size) working.set(id, shifts);
      else working.delete(id);
    } else {
      const counts = a.schedule_date < date ? earlier : later;
      const count = (counts.get(id) ?? 0) + (add ? 1 : -1);
      if (count) counts.set(id, count);
      else counts.delete(id);
    }
    if (shifts.size && earlier.has(id)) countedEarlier.add(id);
    else countedEarlier.delete(id);
    if (shifts.size && later.has(id)) sharedWithNext.add(id);
    else sharedWithNext.delete(id);
    if (shifts.size > 1 || countedEarlier.has(id))
      overlaps.set(id, shifts.values().next().value!);
    else overlaps.delete(id);
  }
  for (const [index, start] of bounds.entries()) {
    const end = bounds[index + 1],
      change = events.get(start);
    if (!change || end === undefined) break;
    for (const a of change.remove) update(a, false);
    for (const a of change.add) update(a, true);
    if (countedEarlier.size || sharedWithNext.size) crossDayOverlap = true;
    const gap: Segment["gap"] = blocked.size
      ? { shift: blocked.values().next().value!, reason: "Blocked" }
      : open.size
        ? { shift: open.values().next().value!, reason: "Open" }
        : overlaps.size
          ? { shift: overlaps.values().next().value!, reason: "Double-booked" }
          : null;
    const validCovered = working.size - countedEarlier.size;
    const last = segments.at(-1);
    if (
      last &&
      last.end === start &&
      last.required === required &&
      last.validCovered === validCovered &&
      last.gap?.shift.id === gap?.shift.id
    ) {
      last.end = end;
    } else segments.push({ start, end, required, validCovered, gap });
  }
  return { segments, crossDayOverlap };
}

/** All offsets are civil minutes from midnight on the operational date. */
export function handoffTimeline(
  date: string,
  assignments: readonly Assignment[],
  positionRank: (id: string) => number,
  issues?: Issues,
  adjacentDays: readonly (readonly Assignment[])[] = [],
) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return null;
  const origin = localDateOrdinal(parsed.value) * 1440;
  const intervals: Interval[] = [];
  let first = Infinity,
    last = -Infinity;
  const workers = new Set<string>();
  let start = 7 * 60,
    end = 0;
  for (const assignment of assignments) {
    if (assignment.schedule_date !== date) continue;
    const from = wallClockMinutes(assignment.actual_start_datetime);
    const to = wallClockMinutes(assignment.actual_end_datetime);
    if (from === null || to === null || to <= from) return null;
    if (
      assignment.assigned_employee_id &&
      !assignment.open_shift &&
      issues?.get(assignment.id)?.severity !== "error"
    )
      workers.add(assignment.assigned_employee_id);
    first = Math.min(first, from);
    last = Math.max(last, to);
    start = Math.min(start, Math.floor((from - origin) / 60) * 60);
    end = Math.max(end, Math.ceil((to - origin) / 60) * 60);
    intervals.push({ assignment, start: from - origin, end: to - origin });
  }
  const neighbors: Interval[] = [];
  for (const day of adjacentDays) {
    for (const assignment of day) {
      if (
        !assignment.assigned_employee_id ||
        !workers.has(assignment.assigned_employee_id) ||
        assignment.open_shift ||
        issues?.get(assignment.id)?.severity === "error"
      )
        continue;
      const from = wallClockMinutes(assignment.actual_start_datetime);
      const to = wallClockMinutes(assignment.actual_end_datetime);
      if (from === null || to === null || to <= from) return null;
      if (from >= last || to <= first) continue;
      neighbors.push({
        assignment,
        start: Math.max(first, from) - origin,
        end: Math.min(last, to) - origin,
      });
    }
  }
  end = Math.max(end, start + 1440);
  const percent = (minute: number) => ((minute - start) * 100) / (end - start);
  const lanes = new Map<string, Lane>();
  for (const interval of intervals.sort(
    (a, b) => a.start - b.start || a.end - b.end,
  )) {
    const a = interval.assignment;
    const id = a.shift_position_id;
    const lane: Lane = lanes.get(id) ?? {
      order: a.coverage_sort_order_snapshot,
      name: positionLabel(a),
      id,
      bars: [],
      ends: [],
    };
    lane.order = Math.min(lane.order, a.coverage_sort_order_snapshot);
    // Equal starts arrive together. Every track through the preceding
    // bar is still occupied, even for a large batch of simultaneous slots.
    const last = lane.bars.at(-1);
    let track = last?.start === interval.start ? last.track + 1 : 0;
    while (track < lane.ends.length && lane.ends[track]! > interval.start)
      track++;
    lane.ends[track] = interval.end;
    lane.bars.push({
      ...interval,
      track,
      leftPct: percent(interval.start),
      widthPct: percent(interval.end) - percent(interval.start),
    });
    lanes.set(id, lane);
  }
  return {
    start,
    end,
    percent,
    midnightPct: percent(1440),
    lanes: [...lanes.values()].sort(
      (a, b) =>
        positionRank(a.id) - positionRank(b.id) ||
        a.order - b.order ||
        a.name.localeCompare(b.name),
    ),
    ...computeCoverageSegments(date, intervals, neighbors, issues),
  };
}
