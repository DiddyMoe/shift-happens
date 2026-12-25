import { useMemo, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { dayAndTime } from "../lib/handoffWeeks";
import { desktopInvoke } from "../lib/ipc";
import { moveDate } from "../lib/localDate";
import type { Assignment, Schedule } from "../lib/schedules";
import {
  paidOnce,
  shortRestMinutes,
  stretchEnd,
  workweekRange,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { staffLabels } from "../lib/staffLabels";

export type RunKind = "work" | "night" | "long";
type Edge = {
  shifts: Shift[];
  runs: Record<string, Record<RunKind, number>>;
};

type Shift = Pick<
  Assignment,
  | "schedule_id"
  | "assigned_employee_id"
  | "employee_display_name_snapshot"
  | "employee_first_name_snapshot"
  | "employee_last_name_snapshot"
  | "roster_label"
  | "schedule_date"
  | "actual_start_datetime"
  | "actual_end_datetime"
  | "shift_paid_minutes_snapshot"
  | "shift_recovery_snapshot"
  | "assignment_source"
>;
function useNeighbor(options: readonly Schedule[], previous: boolean) {
  const [choice, setChoice] = useState<string>();
  const selected =
    choice === undefined && options.length === 1
      ? options[0]
      : options.find((s) => s.id === choice);
  const { currentData, loading, error, reload } = useCommandQuery(
    selected ? `${selected.id}:${selected.revision}` : null,
    () =>
      desktopInvoke<Edge>("get_boundary_shifts", {
        request: {
          schedule: { id: selected?.id, expected_revision: selected?.revision },
          previous,
        },
      }),
  );
  return {
    options,
    selected,
    onChoose: setChoice,
    edge: currentData,
    loading,
    error,
    reload,
  };
}
export type Neighbor = ReturnType<typeof useNeighbor>;

function crossingRuns(
  schedule: Schedule,
  rows: readonly Assignment[],
  before: Edge | null,
  after: Edge | null,
  names: ReadonlyMap<string, string>,
) {
  const result: {
    employeeId: string;
    name: string;
    kind: RunKind;
    count: number;
    start: string;
    end: string;
  }[] = [];
  if (!before && !after) return result;
  const grouped = new Map<string, Map<string, Record<RunKind, boolean>>>();
  for (const a of rows) {
    const id = a.assigned_employee_id;
    if (!id || a.open_shift || (!before?.runs[id] && !after?.runs[id]))
      continue;
    const days = grouped.get(id) ?? new Map<string, Record<RunKind, boolean>>();
    const day = days.get(a.schedule_date) ?? {
      work: true,
      night: false,
      long: false,
    };
    day.night ||= a.shift_night_snapshot;
    // Assignment loading verifies both durations against the actual interval.
    day.long ||=
      a.shift_paid_minutes_snapshot + a.shift_lunch_minutes_snapshot >= 12 * 60;
    days.set(a.schedule_date, day);
    grouped.set(id, days);
  }
  const first = schedule.start_date,
    last = schedule.end_date;
  for (const [id, days] of grouped) {
    const name = names.get(id) ?? "Employee";
    for (const kind of ["work", "night", "long"] as const) {
      const previous = before?.runs[id]?.[kind] ?? 0;
      const next = after?.runs[id]?.[kind] ?? 0;
      if (previous && days.get(first)?.[kind]) {
        let end = first,
          count = previous + 1;
        while (end < last && days.get(moveDate(end, 1))?.[kind]) {
          end = moveDate(end, 1);
          count++;
        }
        // A short draft can be part of a single run spanning both finals.
        const tail = end === last ? next : 0;
        result.push({
          employeeId: id,
          name,
          kind,
          count: count + tail,
          start: moveDate(first, -previous),
          end: moveDate(end, tail),
        });
        if (tail) continue;
      }
      if (next && days.get(last)?.[kind]) {
        let start = last,
          count = next + 1;
        while (start > first && days.get(moveDate(start, -1))?.[kind]) {
          start = moveDate(start, -1);
          count++;
        }
        result.push({
          employeeId: id,
          name,
          kind,
          count,
          start,
          end: moveDate(last, next),
        });
      }
    }
  }
  return result.sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
}

function analyze(
  schedule: Schedule,
  rows: readonly Assignment[],
  previous: Edge | null,
  next: Edge | null,
  policy: SchedulingPolicy,
) {
  const alerts: {
    readonly employeeId: string;
    readonly date: string;
    readonly text: string;
  }[] = [];
  const weeks = new Map<
    string,
    Map<
      string,
      { employeeId: string; name: string; draft: number; final: number }
    >
  >();
  if (!previous && !next) return { alerts, weeks, runs: [] };
  const before = previous?.shifts;
  const after = next?.shifts;
  // Draft shifts are added first. Keep that label across runs, rest alerts
  // and weekly totals even if a final captured an older name.
  const labels = staffLabels([], rows, before ?? [], after ?? []);
  const names = new Map<string, string>();
  const first = workweekRange(schedule.start_date, policy.workweekStart);
  const last = workweekRange(schedule.end_date, policy.workweekStart);
  if (before && first && first.start < schedule.start_date)
    weeks.set(first.start, new Map());
  if (after && last && last.endInclusive > schedule.end_date)
    weeks.set(last.start, new Map());
  const grouped = new Map<string, Shift[]>();
  // Time a person's shifts share, as in a double shift, is paid once.
  const paid = paidOnce<Shift>([...rows, ...(before ?? []), ...(after ?? [])]);
  const startLimit = moveDate(schedule.start_date, 6) || schedule.end_date;
  const endLimit = moveDate(schedule.end_date, -6) || schedule.start_date;
  function add(a: Shift) {
    const id = a.assigned_employee_id;
    if (!id) return;
    if (!names.has(id)) {
      const display = a.roster_label ?? a.employee_display_name_snapshot;
      names.set(id, display ? labels.label(id, display) : "Employee");
    }
    const group = grouped.get(id);
    if (group) group.push(a);
    else grouped.set(id, [a]);
    const week =
      first &&
      a.schedule_date >= first.start &&
      a.schedule_date <= first.endInclusive
        ? first
        : last;
    if (
      !week ||
      a.schedule_date < week.start ||
      a.schedule_date > week.endInclusive
    )
      return;
    const totals = weeks.get(week.start);
    if (!totals) return;
    const item = totals.get(id) ?? {
      employeeId: id,
      name: names.get(id)!,
      draft: 0,
      final: 0,
    };
    item[a.schedule_id === schedule.id ? "draft" : "final"] += paid(a);
    totals.set(id, item);
  }
  for (const a of rows)
    if (a.schedule_date <= startLimit || a.schedule_date >= endLimit) add(a);
  before?.forEach(add);
  after?.forEach(add);
  function checkRest(prior: Shift, current: Shift, id: string, name: string) {
    if (prior.schedule_id === current.schedule_id) return;
    const rest = shortRestMinutes(prior, current, policy);
    if (rest === null) return;
    const manual =
      prior.assignment_source === "manual" ||
      current.assignment_source === "manual";
    const draftShift = prior.schedule_id === schedule.id ? prior : current;
    alerts.push({
      employeeId: id,
      date: draftShift.schedule_date,
      text: `${name}, ${formatHours(rest)} rest from ${dayAndTime(prior.actual_end_datetime)} to ${dayAndTime(current.actual_start_datetime)} (at least ${formatHours(policy.minimumRestMinutes)}${manual ? ", placed by hand" : ""})`,
    });
  }
  for (const [id, items] of grouped) {
    if (items.length < 2) continue;
    const name = names.get(id)!;
    // A manual double must not turn a generated shift's short rest into a
    // manual override just because it was listed first.
    items.sort(
      (a, b) =>
        a.actual_start_datetime.localeCompare(b.actual_start_datetime) ||
        Number(a.assignment_source === "manual") -
          Number(b.assignment_source === "manual"),
    );
    let latest: Shift | undefined;
    let generated: Shift | undefined;
    const active: Shift[] = [];
    for (const current of items) {
      for (let i = active.length - 1; i >= 0; i--) {
        const prior = active[i]!;
        if (prior.actual_end_datetime <= current.actual_start_datetime) {
          active.splice(i, 1);
          continue;
        }
        if (prior.schedule_id !== current.schedule_id) {
          const draftShift =
            prior.schedule_id === schedule.id ? prior : current;
          alerts.push({
            employeeId: id,
            date: draftShift.schedule_date,
            text: `${name}, two shifts at once from ${dayAndTime(current.actual_start_datetime)} to ${dayAndTime(prior.actual_end_datetime < current.actual_end_datetime ? prior.actual_end_datetime : current.actual_end_datetime)}`,
          });
        }
      }
      active.push(current);
      if (latest) checkRest(latest, current, id, name);
      // Show manual overrides as well as the generated-only gaps that
      // validation would report if the rosters were a single schedule.
      if (current.assignment_source === "generated") {
        if (generated && generated !== latest)
          checkRest(generated, current, id, name);
        generated = stretchEnd(generated, current, policy);
      }
      latest = stretchEnd(latest, current, policy);
    }
  }
  const runs = crossingRuns(schedule, rows, previous, next, names);
  return { alerts, weeks, runs };
}

/**
 * What the final schedules right before and after this one change: rest, runs
 * and weekly hours across the edges. A single neighbor on a side is included by
 * itself, otherwise the manager chooses one.
 */
export function useBoundary(
  schedule: Schedule,
  schedules: readonly Schedule[],
  assignments: readonly Assignment[],
  policy: SchedulingPolicy,
) {
  const finals = schedules.filter(
    (s) => s.status === "final" && !s.archived_at && s.id !== schedule.id,
  );
  const dayBefore = moveDate(schedule.start_date, -1);
  const dayAfter = moveDate(schedule.end_date, 1);
  const previous = useNeighbor(
    finals.filter((s) => s.end_date === dayBefore),
    true,
  );
  const next = useNeighbor(
    finals.filter((s) => s.start_date === dayAfter),
    false,
  );
  const { alerts, weeks, runs } = useMemo(
    () => analyze(schedule, assignments, previous.edge, next.edge, policy),
    [schedule, assignments, previous.edge, next.edge, policy],
  );
  const threshold = policy.weeklyOvertimeThresholdMinutes;
  const isOvertime = (t: { draft: number; final: number }) =>
    t.draft + t.final > threshold;
  return {
    previous,
    next,
    alerts,
    weeks,
    runs,
    longRuns: runs.filter(
      (r) => r.kind === "work" && r.count > policy.maxConsecutiveWorkdays,
    ).length,
    overtime: Array.from(weeks.values()).reduce(
      (sum, totals) => sum + [...totals.values()].filter(isOvertime).length,
      0,
    ),
    isOvertime,
    hasEdge: !!(previous.edge || next.edge),
    /** What was compared, for a sentence such as "No short rest between …". */
    sides:
      previous.edge && next.edge
        ? "the schedules"
        : previous.edge
          ? "this schedule and the one before"
          : "this schedule and the one after",
    checking: previous.loading || next.loading,
  };
}
export type Boundary = ReturnType<typeof useBoundary>;
