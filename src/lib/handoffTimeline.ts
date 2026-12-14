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

// Half-open intervals. At a handoff the ending shift no longer counts.
export function computeCoverageSegments(
  intervals: readonly Interval[],
  issues?: Issues,
) {
  const events = new Map<number, { add: Assignment[]; remove: Assignment[] }>();
  function event(at: number) {
    const entry = events.get(at) ?? { add: [], remove: [] };
    events.set(at, entry);
    return entry;
  }
  for (const { start, end, assignment } of intervals) {
    event(start).add.push(assignment);
    event(end).remove.push(assignment);
  }
  const bounds = [...events.keys()].sort((a, b) => a - b);
  const open = new Map<string, Assignment>();
  const blocked = new Map<string, Assignment>();
  const working = new Map<string, Map<string, Assignment>>();
  const overlaps = new Map<string, Assignment>();
  let required = 0;
  const segments: Segment[] = [];
  // An employee can cover one position at a time, even if a manager
  // acknowledged a double shift. Keep one link to review each shortfall.
  function update(a: Assignment, add: boolean) {
    const id = a.assigned_employee_id;
    const invalid = issues?.get(a.id)?.severity === "error";
    if (invalid || !id || a.open_shift) {
      const group = invalid ? blocked : open;
      if (add) group.set(a.id, a);
      else group.delete(a.id);
      return;
    }
    const shifts = working.get(id) ?? new Map<string, Assignment>();
    if (add) shifts.set(a.id, a);
    else shifts.delete(a.id);
    if (shifts.size) working.set(id, shifts);
    else working.delete(id);
    if (shifts.size > 1) overlaps.set(id, shifts.values().next().value!);
    else overlaps.delete(id);
  }
  for (const [index, start] of bounds.entries()) {
    const end = bounds[index + 1],
      change = events.get(start);
    if (!change || end === undefined) break;
    required += change.add.length - change.remove.length;
    for (const a of change.remove) update(a, false);
    for (const a of change.add) update(a, true);
    const gap: Segment["gap"] = blocked.size
      ? { shift: blocked.values().next().value!, reason: "Blocked" }
      : open.size
        ? { shift: open.values().next().value!, reason: "Open" }
        : overlaps.size
          ? { shift: overlaps.values().next().value!, reason: "Double-booked" }
          : null;
    const validCovered = working.size;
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
  return segments;
}

/** All offsets are civil minutes from midnight on the operational date. */
export function handoffTimeline(
  date: string,
  assignments: readonly Assignment[],
  positionRank: (id: string) => number,
  issues?: Issues,
) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return null;
  const origin = localDateOrdinal(parsed.value) * 1440;
  const intervals: Interval[] = [];
  let start = 7 * 60,
    end = 0;
  for (const assignment of assignments) {
    if (assignment.schedule_date !== date) continue;
    const from = wallClockMinutes(assignment.actual_start_datetime);
    const to = wallClockMinutes(assignment.actual_end_datetime);
    if (from === null || to === null || to <= from) return null;
    start = Math.min(start, Math.floor((from - origin) / 60) * 60);
    end = Math.max(end, Math.ceil((to - origin) / 60) * 60);
    intervals.push({ assignment, start: from - origin, end: to - origin });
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
      name: a.position_display_snapshot ?? a.position_name_snapshot,
      id,
      bars: [],
      ends: [],
    };
    lane.order = Math.min(lane.order, a.coverage_sort_order_snapshot);
    let track = lane.ends.findIndex((last) => last <= interval.start);
    if (track < 0) track = lane.ends.length;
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
    segments: computeCoverageSegments(intervals, issues),
  };
}
