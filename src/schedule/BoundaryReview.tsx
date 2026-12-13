import { useMemo, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { desktopInvoke } from "../lib/ipc";
import {
  addLocalDays,
  formatLocalDate,
  parseLocalDate,
} from "../lib/localDate";
import type { Assignment, Schedule } from "../lib/schedules";
import {
  wallClockMinutes,
  workweekRange,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { LoadError } from "../RecordControls";

type Shift = Pick<
  Assignment,
  | "schedule_id"
  | "assigned_employee_id"
  | "employee_display_name_snapshot"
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
      desktopInvoke<Shift[]>("get_boundary_shifts", {
        request: {
          schedule: { id: selected?.id, expected_revision: selected?.revision },
          previous,
        },
      }),
  );
  const label = previous ? "Previous" : "Next";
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
              {s.name} · {s.start_date} – {s.end_date}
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
    rows:
      selected && !query.stale && !query.loading && !query.error
        ? query.data
        : null,
  };
}

function analyze(
  schedule: Schedule,
  rows: readonly Shift[],
  before: readonly Shift[] | null,
  after: readonly Shift[] | null,
  policy: SchedulingPolicy,
) {
  const alerts: string[] = [];
  const weeks = new Map<
    string,
    Map<string, { name: string; draft: number; final: number }>
  >();
  if (!before && !after) return { alerts, weeks };
  const first = workweekRange(schedule.start_date, policy.workweekStart);
  const last = workweekRange(schedule.end_date, policy.workweekStart);
  if (before && first && first.start < schedule.start_date)
    weeks.set(first.start, new Map());
  if (after && last && last.endInclusive > schedule.end_date)
    weeks.set(last.start, new Map());
  const grouped = new Map<string, Shift[]>();
  const startLimit = offset(schedule.start_date, 6) || schedule.end_date;
  const endLimit = offset(schedule.end_date, -6) || schedule.start_date;
  function add(a: Shift) {
    const id = a.assigned_employee_id;
    if (!id) return;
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
      name: a.employee_display_name_snapshot ?? "Employee",
      draft: 0,
      final: 0,
    };
    item[a.schedule_id === schedule.id ? "draft" : "final"] +=
      a.shift_paid_minutes_snapshot;
    totals.set(id, item);
  }
  for (const a of rows)
    if (a.schedule_date <= startLimit || a.schedule_date >= endLimit) add(a);
  before?.forEach(add);
  after?.forEach(add);
  for (const items of grouped.values()) {
    if (items.length < 2) continue;
    items.sort((a, b) =>
      a.actual_start_datetime.localeCompare(b.actual_start_datetime),
    );
    let latest: Shift | undefined;
    const active: Shift[] = [];
    for (const current of items) {
      const name = current.employee_display_name_snapshot ?? "Employee";
      const time = (s: string) => s.slice(0, 16).replace("T", " ");
      for (let i = active.length - 1; i >= 0; i--) {
        const prior = active[i]!;
        if (prior.actual_end_datetime <= current.actual_start_datetime) {
          active.splice(i, 1);
          continue;
        }
        if (prior.schedule_id !== current.schedule_id)
          alerts.push(
            `${name} · Overlap from ${time(current.actual_start_datetime)} to ${time(prior.actual_end_datetime < current.actual_end_datetime ? prior.actual_end_datetime : current.actual_end_datetime)}`,
          );
      }
      active.push(current);
      if (
        latest &&
        latest.schedule_id !== current.schedule_id &&
        latest.actual_end_datetime <= current.actual_start_datetime &&
        (policy.quickTurnaroundRuleEnabled || latest.shift_recovery_snapshot)
      ) {
        const end = wallClockMinutes(latest.actual_end_datetime),
          start = wallClockMinutes(current.actual_start_datetime);
        if (
          end !== null &&
          start !== null &&
          start - end < policy.minimumRestMinutes
        ) {
          const manual = [latest, current].some(
            (a) => a.assignment_source === "manual",
          );
          alerts.push(
            `${name} · ${formatHours(start - end)} rest from ${time(latest.actual_end_datetime)} to ${time(current.actual_start_datetime)} (target ${formatHours(policy.minimumRestMinutes)}${manual ? ", manual override" : ""})`,
          );
        }
      }
      if (!latest || current.actual_end_datetime > latest.actual_end_datetime)
        latest = current;
    }
  }
  return { alerts, weeks };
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
  const { alerts, weeks } = useMemo(
    () => analyze(schedule, assignments, previous.rows, next.rows, policy),
    [schedule, assignments, previous.rows, next.rows, policy],
  );
  const any = previous.rows || next.rows;
  const failure = previous.query.error || next.query.error;
  return (
    <section className="roster-review" aria-label="Adjacent schedules">
      <h3>Adjacent schedules</h3>
      <div className="neighbor-options">
        {previous.control}
        {next.control}
      </div>
      <small>
        Advisory only. Totals include this draft and selected final schedules
        only. Missing days can leave a workweek incomplete.
      </small>
      {[previous, next].map(
        ({ query }, i) =>
          query.error && (
            <LoadError key={i} message={query.error} onRetry={query.reload} />
          ),
      )}
      {previous.query.loading || next.query.loading ? (
        <p role="status">Checking adjacent shifts…</p>
      ) : (
        any &&
        !failure && (
          <>
            {alerts.length ? (
              <ul className="notice notice-warn">
                {alerts.map((text, i) => (
                  <li key={i}>{text}</li>
                ))}
              </ul>
            ) : (
              <p>
                No overlapping shifts or short rest found across the selected
                schedules.
              </p>
            )}
            {Array.from(weeks, ([date, totals]) => {
              const staff = [...totals.values()].filter((t) => t.final > 0);
              const threshold = policy.weeklyOvertimeThresholdMinutes;
              const over = staff.filter(
                (t) => t.draft + t.final > threshold,
              ).length;
              return (
                <details key={date} open={over > 0}>
                  <summary>
                    Week of {date} · {over} over {formatHours(threshold)}
                  </summary>
                  {staff.length === 0 ? (
                    <p>No adjacent paid shifts this week.</p>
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
