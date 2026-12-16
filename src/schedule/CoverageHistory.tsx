import { weekdayNames } from "../lib/calendar";
import { Activity, useMemo, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { desktopInvoke } from "../lib/ipc";
import { localWeekday, parseLocalDate } from "../lib/localDate";

import type { Schedule } from "../lib/schedules";
import { HowItWorks, LoadError } from "../RecordControls";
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
  const report = useCommandQuery(
    JSON.stringify(request),
    () => desktopInvoke<Report>("get_coverage_history", { request }),
    250,
  );
  const [gapsOnly, setGapsOnly] = useState(false);
  const [subTab, setSubTab] = useState<"gaps" | "publications">("gaps");
  const summary = useMemo(
    () => (report.data ? summarize(report.data.days) : null),
    [report.data],
  );
  if (report.error)
    return <LoadError message={report.error} onRetry={report.reload} />;
  if (report.loading || report.stale || !report.data)
    return (
      <p className="status-line" role="status">
        Loading coverage…
      </p>
    );
  if (!summary)
    return (
      <p className="notice notice-error" role="alert">
        A shift has an invalid operational date.
      </p>
    );
  const repeated = summary.rows.filter((r) => r.gaps.length >= 2);
  const fillRate =
    summary.slots > 0
      ? Math.round(((summary.slots - summary.open) / summary.slots) * 100)
      : 100;
  const rows = gapsOnly ? repeated : summary.rows;
  return (
    <>
      <div className="kpi-strip">
        <div className={`kpi-tile${fillRate === 100 ? " is-ok" : " is-warn"}`}>
          <span className="kpi-label">Fill rate</span>
          <span className="kpi-value">{fillRate}%</span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Scheduled slots</span>
          <span className="kpi-value">{summary.slots}</span>
        </div>
        <div className={`kpi-tile${summary.open > 0 ? " is-warn" : " is-ok"}`}>
          <span className="kpi-label">Open slots</span>
          <span className="kpi-value">{summary.open}</span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Manually edited</span>
          <span className="kpi-value">{summary.edited}</span>
        </div>
        <div
          className={`kpi-tile${repeated.length > 0 ? " is-danger" : " is-ok"}`}
        >
          <span className="kpi-label">Repeated-gap days</span>
          <span className="kpi-value">{repeated.length}</span>
        </div>
      </div>

      <div className="hist-subbar">
        <div
          className="segmented"
          role="group"
          aria-label="Coverage history sections"
        >
          <button
            type="button"
            aria-pressed={subTab === "gaps"}
            onClick={() => setSubTab("gaps")}
          >
            Coverage gaps ({summary.rows.length})
          </button>
          <button
            type="button"
            aria-pressed={subTab === "publications"}
            onClick={() => setSubTab("publications")}
          >
            Publication lead times ({plans.length})
          </button>
        </div>
        {subTab === "gaps" && (
          <label className="choice-line">
            <input
              type="checkbox"
              checked={gapsOnly}
              onChange={(e) => setGapsOnly(e.target.checked)}
            />
            Repeated gaps only ({repeated.length})
          </label>
        )}
      </div>

      {/* Hidden, not unmounted, so open publication edits survive a tab switch. */}
      <Activity mode={subTab === "gaps" ? "visible" : "hidden"}>
        {rows.length ? (
          <div className="review-results">
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Position</th>
                    <th scope="col">Weekday</th>
                    <th scope="col">Dates with gaps</th>
                    <th scope="col" className="num">
                      Open slots
                    </th>
                    <th scope="col" className="num">
                      Total slots
                    </th>
                    <th scope="col" className="num">
                      Edited
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.weekday}:${r.name}`}>
                      <td>
                        <strong>{r.name}</strong>
                      </td>
                      <td>{weekdayNames[r.weekday]}</td>
                      <td>
                        {r.gaps.length ? (
                          <details className="fairness-dates">
                            <summary>
                              <span
                                className={`tag ${r.gaps.length >= 2 ? "tag-danger" : "tag-warn"} display`}
                              >
                                {r.gaps.length} of {r.dates}
                              </span>
                            </summary>
                            <div>{[...r.gaps].sort().join(", ")}</div>
                          </details>
                        ) : (
                          <span className="tag tag-ok display">
                            0 of {r.dates}
                          </span>
                        )}
                      </td>
                      <td className="num display">{r.open}</td>
                      <td className="num display">{r.slots}</td>
                      <td className="num display">{r.edited}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <p className="summary-line">
            {gapsOnly
              ? "No position had open slots on two or more occurrences of the same weekday."
              : "No scheduled slots in this window."}
          </p>
        )}
        <HowItWorks label="How coverage gaps are counted">
          <p>
            Scheduled figures only. Each slot counts once on its operational
            date. Edits include saved changes to staffing, notes or locks. Open
            and edited counts can overlap. Gaps show dates with open slots out
            of dates requiring that position.
          </p>
        </HowItWorks>
      </Activity>
      <Activity mode={subTab === "publications" ? "visible" : "hidden"}>
        <section className="publication-history">
          <p className="fine-print">
            Record when staff received each final roster. Lead time uses the
            full roster&rsquo;s start date. Recording publication replaces the
            staff comparison. Reopening resets the date but keeps the
            comparison. Archived dates are read-only.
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
      </Activity>
    </>
  );
}
