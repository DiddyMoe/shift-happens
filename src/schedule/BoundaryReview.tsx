import { wallClockMinutes, displayLocalDateTime } from "../lib/localDateTime";
import { useMemo, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { desktopInvoke } from "../lib/ipc";
import {
  addLocalDays,
  formatLocalDate,
  parseLocalDate,
} from "../lib/localDate";
import {
  planChoiceDetails,
  planLabel,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { staffLabels } from "../lib/staffLabels";
import {
  paidOnce,
  workweekRange,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { LoadError } from "../RecordControls";

type RunKind = "work" | "night" | "long";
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
function offset(date: string, days: number) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return "";
  const result = addLocalDays(parsed.value, days);
  return result.ok ? formatLocalDate(result.value) : "";
}

function useNeighbor(options: readonly Schedule[], previous: boolean) {
  const [choice, setChoice] = useState<string>();
  const selected =
    choice === undefined && options.length === 1
      ? options[0]
      : options.find((s) => s.id === choice);
  const query = useCommandQuery(
    selected ? `${selected.id}:${selected.revision}` : null,
    () =>
      desktopInvoke<Edge>("get_boundary_shifts", {
        request: {
          schedule: { id: selected?.id, expected_revision: selected?.revision },
          previous,
        },
      }),
  );
  const label = previous ? "Previous" : "Next";
  const details = planChoiceDetails(options);
  const control = (
    <label>
      {label} final
      {options.length === 0 ? (
        <span className="muted">No adjacent final schedule</span>
      ) : (
        <select
          value={selected?.id ?? ""}
          onChange={(e) => setChoice(e.target.value)}
        >
          <option value="">Choose a roster to include</option>
          {options.map((s) => (
            <option key={s.id} value={s.id}>
              {planLabel(s)}
              {details.has(s.id) && " · " + details.get(s.id)}
            </option>
          ))}
        </select>
      )}
    </label>
  );
  return {
    control,
    selected,
    query,
    edge: query.currentData,
  };
}

const runLabels = {
  work: "workdays",
  night: "nights",
  long: "days with 12 h+ shifts",
};
function crossingRuns(
  schedule: Schedule,
  rows: readonly Assignment[],
  before: Edge | null,
  after: Edge | null,
  names: ReadonlyMap<string, string>,
) {
  const result: {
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
        while (end < last && days.get(offset(end, 1))?.[kind]) {
          end = offset(end, 1);
          count++;
        }
        // A short draft can be part of a single run spanning both finals.
        const tail = end === last ? next : 0;
        result.push({
          name,
          kind,
          count: count + tail,
          start: offset(first, -previous),
          end: offset(end, tail),
        });
        if (tail) continue;
      }
      if (next && days.get(last)?.[kind]) {
        let start = last,
          count = next + 1;
        while (start > first && days.get(offset(start, -1))?.[kind]) {
          start = offset(start, -1);
          count++;
        }
        result.push({ name, kind, count, start, end: offset(last, next) });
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
  const alerts: string[] = [];
  const weeks = new Map<
    string,
    Map<string, { name: string; draft: number; final: number }>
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
  const startLimit = offset(schedule.start_date, 6) || schedule.end_date;
  const endLimit = offset(schedule.end_date, -6) || schedule.start_date;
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
  // On equal ends prefer an applicable rest rule, then a generated shift.
  function restPriority(shift: Shift) {
    if (!policy.quickTurnaroundRuleEnabled && !shift.shift_recovery_snapshot)
      return 0;
    return shift.assignment_source === "generated" ? 2 : 1;
  }
  function later(prior: Shift | undefined, current: Shift) {
    if (
      !prior ||
      current.actual_end_datetime > prior.actual_end_datetime ||
      (current.actual_end_datetime === prior.actual_end_datetime &&
        restPriority(current) > restPriority(prior))
    )
      return current;
    return prior;
  }
  function checkRest(prior: Shift, current: Shift, name: string) {
    // A shift that overlaps or starts as the last ends, as in a double, owes no rest.
    if (
      prior.schedule_id === current.schedule_id ||
      prior.actual_end_datetime >= current.actual_start_datetime ||
      (!policy.quickTurnaroundRuleEnabled && !prior.shift_recovery_snapshot)
    )
      return;
    const end = wallClockMinutes(prior.actual_end_datetime),
      start = wallClockMinutes(current.actual_start_datetime);
    if (
      end === null ||
      start === null ||
      start - end >= policy.minimumRestMinutes
    )
      return;
    const manual =
      prior.assignment_source === "manual" ||
      current.assignment_source === "manual";
    alerts.push(
      `${name} · ${formatHours(start - end)} rest from ${displayLocalDateTime(prior.actual_end_datetime)} to ${displayLocalDateTime(current.actual_start_datetime)} (target ${formatHours(policy.minimumRestMinutes)}${manual ? ", manual override" : ""})`,
    );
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
        if (prior.schedule_id !== current.schedule_id)
          alerts.push(
            `${name} · Overlap from ${displayLocalDateTime(current.actual_start_datetime)} to ${displayLocalDateTime(prior.actual_end_datetime < current.actual_end_datetime ? prior.actual_end_datetime : current.actual_end_datetime)}`,
          );
      }
      active.push(current);
      if (latest) checkRest(latest, current, name);
      // Show manual overrides as well as the generated-only gaps that
      // validation would report if the rosters were a single schedule.
      if (current.assignment_source === "generated") {
        if (generated && generated !== latest)
          checkRest(generated, current, name);
        generated = later(generated, current);
      }
      latest = later(latest, current);
    }
  }
  const runs = crossingRuns(schedule, rows, previous, next, names);
  return { alerts, weeks, runs };
}

export function BoundaryReview({
  schedule,
  schedules,
  assignments,
  policy,
}: {
  schedule: Schedule;
  schedules: readonly Schedule[];
  assignments: readonly Assignment[];
  policy: SchedulingPolicy;
}) {
  const finals = schedules.filter(
    (s) => s.status === "final" && !s.archived_at && s.id !== schedule.id,
  );
  const priorDate = offset(schedule.start_date, -1),
    nextDate = offset(schedule.end_date, 1);
  const previous = useNeighbor(
    finals.filter((s) => s.end_date === priorDate),
    true,
  );
  const next = useNeighbor(
    finals.filter((s) => s.start_date === nextDate),
    false,
  );
  const { alerts, weeks, runs } = useMemo(
    () => analyze(schedule, assignments, previous.edge, next.edge, policy),
    [schedule, assignments, previous.edge, next.edge, policy],
  );
  const overLimit = runs.filter(
    (r) => r.kind === "work" && r.count > policy.maxConsecutiveWorkdays,
  ).length;
  const any = previous.edge || next.edge;
  const knownStart =
    previous.edge && previous.selected
      ? previous.selected.start_date
      : schedule.start_date;
  const knownEnd =
    next.edge && next.selected ? next.selected.end_date : schedule.end_date;
  return (
    <section className="roster-review" aria-label="Adjacent schedules">
      <h3>Adjacent schedules</h3>
      <div className="neighbor-options">
        {previous.control}
        {next.control}
      </div>
      <small>
        Advisory only. Counts cover this draft and loaded finals. Dates outside
        them are unknown and runs may be longer.
        {!previous.edge && priorDate && ` Work on ${priorDate} is unknown.`}
        {!next.edge && nextDate && ` Work on ${nextDate} is unknown.`}
      </small>
      {[previous, next].map(
        ({ query }, i) =>
          query.error && (
            <LoadError
              key={i}
              message={`${i === 0 ? "Previous" : "Next"} final could not be included. ${query.error}`}
              onRetry={query.reload}
            />
          ),
      )}
      {previous.query.loading || next.query.loading ? (
        <p role="status">Checking adjacent shifts…</p>
      ) : (
        any && (
          <>
            {alerts.length ? (
              <ul className="notice notice-warn">
                {alerts.map((text, i) => (
                  <li key={i}>{text}</li>
                ))}
              </ul>
            ) : (
              <p>
                No overlapping shifts or short rest found across the loaded
                schedules.
              </p>
            )}
            {runs.length ? (
              <details open={overLimit > 0 || runs.length <= 6}>
                <summary>
                  Consecutive days across rosters ({runs.length})
                  {overLimit > 0 &&
                    ` · ${overLimit} over the ${policy.maxConsecutiveWorkdays}-day limit`}
                </summary>
                <small>
                  Each operational date counts once. Nights use the shift’s
                  night flag. A long shift spans at least 12 hours including
                  breaks.
                </small>
                <ul className="boundary-runs">
                  {runs.map((r, i) => (
                    <li key={i}>
                      <strong>
                        {r.name} · {r.count} {runLabels[r.kind]}
                      </strong>
                      {r.kind === "work" &&
                        r.count > policy.maxConsecutiveWorkdays && (
                          <span className="tag tag-warn">Over limit</span>
                        )}
                      <div>
                        {r.start} – {r.end}
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            ) : (
              <p>No consecutive workdays cross the loaded boundaries.</p>
            )}
            {Array.from(weeks, ([date, totals]) => {
              const staff = [...totals.values()];
              const weekEnd = offset(date, 6);
              const partial = knownStart > date || knownEnd < weekEnd;
              const threshold = policy.weeklyOvertimeThresholdMinutes;
              const over = staff.filter(
                (t) => t.draft + t.final > threshold,
              ).length;
              return (
                <details key={date} open={over > 0}>
                  <summary>
                    Week of {date}
                    {partial && " (partial)"} · {over} over{" "}
                    {formatHours(threshold)}
                  </summary>
                  {partial && (
                    <p>
                      Hours include only {knownStart > date ? knownStart : date}{" "}
                      through {knownEnd < weekEnd ? knownEnd : weekEnd}.
                    </p>
                  )}
                  {staff.length === 0 ? (
                    <p>No paid shifts in the included dates.</p>
                  ) : (
                    <ul>
                      {staff.map((t, i) => {
                        const total = t.draft + t.final;
                        return (
                          <li key={i}>
                            {t.name} · {formatHours(t.draft)} draft +{" "}
                            {formatHours(t.final)} final = {formatHours(total)}{" "}
                            {total > threshold && (
                              <strong className="tag tag-warn">
                                {formatHours(total - threshold)} OT
                              </strong>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </details>
              );
            })}
          </>
        )
      )}
    </section>
  );
}
