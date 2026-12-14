import { weekdayNames } from "../lib/calendar";
import { useMemo, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { desktopInvoke } from "../lib/ipc";
import { localWeekday, parseLocalDate } from "../lib/localDate";

import type { Schedule } from "../lib/schedules";
import { LoadError } from "../RecordControls";
import { ReviewTable } from "./ReviewDialog";
import { Publication } from "./Publication";

interface PositionDay {
  date: string;
  position_id: string;
  position: string;
  slots: number;
  open_slots: number;
  edited: number;
}
interface Report {
  days: PositionDay[];
  publications: Record<string, string>;
}
function summarize(days: PositionDay[]) {
  const groups = new Map<
    string,
    {
      name: string;
      latest: string;
      weekday: number;
      dates: number;
      gaps: string[];
      slots: number;
      open: number;
      edited: number;
    }
  >();
  let slots = 0,
    open = 0,
    edited = 0;
  for (const day of days) {
    const date = parseLocalDate(day.date);
    if (!date.ok) return null;
    const weekday = localWeekday(date.value);
    const key = weekday + ":" + day.position_id;
    const row = groups.get(key) ?? {
      name: day.position,
      latest: day.date,
      weekday,
      dates: 0,
      gaps: [],
      slots: 0,
      open: 0,
      edited: 0,
    };
    if (day.date > row.latest) {
      row.latest = day.date;
      row.name = day.position;
    }
    row.dates++;
    if (day.open_slots) row.gaps.push(day.date);
    row.slots += day.slots;
    row.open += day.open_slots;
    row.edited += day.edited;
    slots += day.slots;
    open += day.open_slots;
    edited += day.edited;
    groups.set(key, row);
  }
  const rows = [...groups.values()].sort(
    (a, b) =>
      b.gaps.length - a.gaps.length ||
      b.open - a.open ||
      a.name.localeCompare(b.name) ||
      a.weekday - b.weekday,
  );
  return { slots, open, edited, rows };
}

export function CoverageHistory({
  plans,
  details,
  start,
  end,
  onDirty,
  onBusy,
}: {
  plans: Schedule[];
  details: ReadonlyMap<string, string>;
  start: string;
  end: string;
  onDirty: (id: string, dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
}) {
  const today = useLocalToday();
  const request = {
    schedules: plans.map((p) => ({ id: p.id, expected_revision: p.revision })),
    start,
    end,
  };
  const report = useCommandQuery(JSON.stringify(request), () =>
    desktopInvoke<Report>("get_coverage_history", { request }),
  );
  const [gapsOnly, setGapsOnly] = useState(false);
  const summary = useMemo(
    () => (report.data ? summarize(report.data.days) : null),
    [report.data],
  );
  if (report.error)
    return <LoadError message={report.error} onRetry={report.reload} />;
  if (report.loading || report.stale || !report.data)
    return <p role="status">Loading coverage…</p>;
  if (!summary)
    return <p role="alert">A shift has an invalid operational date.</p>;
  const rows = gapsOnly
    ? summary.rows.filter((r) => r.gaps.length >= 2)
    : summary.rows;
  return (
    <>
      <div className="cluster">
        <strong>
          {summary.slots} scheduled slots · {summary.open} open ·{" "}
          {summary.edited} manually edited
        </strong>
        <label>
          <input
            type="checkbox"
            checked={gapsOnly}
            onChange={(e) => setGapsOnly(e.target.checked)}
          />
          Repeated gaps only
        </label>
      </div>
      <p className="fine-print">
        Scheduled figures only. Each slot counts once on its operational date.
        Edits include saved changes to staffing, notes or locks. Open and edited
        counts can overlap. Gaps show dates with open slots out of dates
        requiring that position.
      </p>
      {rows.length ? (
        <ReviewTable
          key={JSON.stringify(request) + gapsOnly}
          headers={[
            "Position",
            "Weekday",
            "Dates with gaps",
            "Open slots",
            "Total slots",
            "Edited",
          ]}
          rows={rows}
          render={(r) => (
            <>
              <td>{r.name}</td>
              <td>{weekdayNames[r.weekday]}</td>
              <td>
                {r.gaps.length ? (
                  <details>
                    <summary>
                      {r.gaps.length} of {r.dates}
                    </summary>
                    {[...r.gaps].sort().join(", ")}
                  </details>
                ) : (
                  "0 of " + r.dates
                )}
              </td>
              <td>{r.open}</td>
              <td>{r.slots}</td>
              <td>{r.edited}</td>
            </>
          )}
        />
      ) : (
        <p>
          {gapsOnly
            ? "No position had open slots on two or more occurrences of the same weekday."
            : "No scheduled slots in this window."}
        </p>
      )}
      <section className="publication-history">
        <h3>Publication lead time</h3>
        <p className="fine-print">
          Record when staff received each final roster. Lead time uses the full
          roster’s start date. Recording publication replaces the staff
          comparison. Reopening resets the date but keeps the comparison.
          Archived dates are read-only.
        </p>
        {plans.map((plan) => (
          <Publication
            key={plan.id + ":" + plan.revision}
            plan={plan}
            detail={details.get(plan.id)}
            initial={report.data?.publications[plan.id] ?? null}
            today={today}
            onDirty={(dirty) => onDirty(plan.id, dirty)}
            onBusy={onBusy}
          />
        ))}
      </section>
    </>
  );
}
