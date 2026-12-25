import { useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import { moveDate } from "../lib/localDate";
import { planChoiceDetails, type Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { LoadError } from "../RecordControls";
import { scheduleDates } from "./causes";
import type { Boundary, Neighbor, RunKind } from "./useBoundary";

const runLabels: Record<RunKind, string> = {
  work: "workdays",
  night: "nights",
  long: "days with long shifts",
};

function NeighborChoice({
  label,
  neighbor: { options, selected, onChoose },
}: {
  label: string;
  neighbor: Neighbor;
}) {
  const details = planChoiceDetails(options);
  return (
    <label>
      {label}
      {options.length === 0 ? (
        <span className="muted">No final schedule</span>
      ) : (
        <select
          value={selected?.id ?? ""}
          onChange={(e) => onChoose(e.target.value)}
        >
          <option value="">Choose a schedule</option>
          {options.map((s) => (
            <option key={s.id} value={s.id}>
              {[...new Set([s.name, scheduleDates(s)]), details.get(s.id)]
                .filter(Boolean)
                .join(", ")}
            </option>
          ))}
        </select>
      )}
    </label>
  );
}

export function BoundaryReview({
  schedule,
  roster,
  policy,
  boundary,
  onOpenAssignment,
}: {
  schedule: Schedule;
  roster?: AssignmentIndex | undefined;
  policy: SchedulingPolicy;
  boundary: Boundary;
  onOpenAssignment?: ((assignmentId: string) => void) | undefined;
}) {
  function findBoundaryShift(
    employeeId: string,
    preferStart: string,
    preferEnd: string,
  ): string | null {
    if (!roster) return null;
    const personShifts = roster.byPerson.get(employeeId) ?? [];
    const match =
      personShifts.find(
        (r) =>
          !r.open_shift &&
          r.schedule_date >= preferStart &&
          r.schedule_date <= preferEnd,
      ) ?? personShifts.find((r) => !r.open_shift);
    return match?.id ?? null;
  }
  const {
    previous,
    next,
    alerts,
    weeks,
    runs,
    longRuns,
    overtime,
    isOvertime,
    hasEdge,
    sides,
    checking,
  } = boundary;
  const threshold = policy.weeklyOvertimeThresholdMinutes;
  useAnnouncement(checking ? "Checking the schedules before and after…" : null);
  useAnnouncement(
    !checking && hasEdge
      ? alerts.length
        ? `${plural(alerts.length, "short rest or overlap", "short rests or overlaps")} between ${sides}.`
        : `No short rest or overlap between ${sides}.`
      : null,
  );
  const knownStart =
    previous.edge && previous.selected
      ? previous.selected.start_date
      : schedule.start_date;
  const knownEnd =
    next.edge && next.selected ? next.selected.end_date : schedule.end_date;
  return (
    <section className="roster-review" aria-label="Adjacent schedules">
      <div className="neighbor-options">
        <NeighborChoice label="Before this one" neighbor={previous} />
        <NeighborChoice label="After this one" neighbor={next} />
      </div>
      <p className="fine-print">
        This does not block finalizing. Only this draft and the final schedules
        chosen here are counted, so a run of days may be longer than shown.
      </p>
      {[previous, next].map(
        ({ error, reload }, i) =>
          error && (
            <LoadError
              key={i}
              message={`The schedule ${i === 0 ? "before" : "after"} this one could not be read. ${error}`}
              onRetry={reload}
            />
          ),
      )}
      {checking ? (
        <p className="status-line">Checking the schedules before and after…</p>
      ) : (
        hasEdge && (
          <>
            <div className="kpi-strip boundary-kpi-strip">
              <div
                className={`kpi-tile ${alerts.length > 0 ? "is-warn" : "is-ok"}`}
              >
                <span className="kpi-label">Short rests or overlaps</span>
                <span className="kpi-value">{alerts.length}</span>
              </div>
              <div className={`kpi-tile ${longRuns > 0 ? "is-warn" : "is-ok"}`}>
                <span className="kpi-label">
                  Runs over {plural(policy.maxConsecutiveWorkdays, "day")}
                </span>
                <span className="kpi-value">{longRuns}</span>
              </div>
              <div className={`kpi-tile ${overtime > 0 ? "is-warn" : "is-ok"}`}>
                <span className="kpi-label">
                  People over {formatHours(threshold)} in a week
                </span>
                <span className="kpi-value">{overtime}</span>
              </div>
            </div>
            {alerts.length ? (
              <div className="notice notice-warn">
                <ul className="boundary-alert-list">
                  {alerts.map((alert, i) => {
                    const shiftId = findBoundaryShift(
                      alert.employeeId,
                      alert.date,
                      alert.date,
                    );
                    return (
                      <li key={i}>
                        {shiftId && onOpenAssignment ? (
                          <button
                            type="button"
                            className="btn-link boundary-alert-link"
                            onClick={() => onOpenAssignment(shiftId)}
                          >
                            {alert.text}
                          </button>
                        ) : (
                          alert.text
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <p className="fine-print">
                No short rest or overlap between {sides}.
              </p>
            )}
            {runs.length ? (
              <details
                className="boundary-details"
                open={longRuns > 0 || runs.length <= 6}
              >
                <summary>
                  {plural(runs.length, "run")} of days across the schedules
                  {longRuns > 0 &&
                    `, ${longRuns} over ${plural(policy.maxConsecutiveWorkdays, "day")}`}
                </summary>
                <p className="fine-print">
                  Each date counts once. A long shift lasts 12 hours or more,
                  breaks included.
                </p>
                <ul className="boundary-runs">
                  {runs.map((r, i) => {
                    const shiftId = findBoundaryShift(
                      r.employeeId,
                      r.start,
                      r.end,
                    );
                    return (
                      <li key={i} className="boundary-run-row">
                        <div className="boundary-run-main">
                          {shiftId && onOpenAssignment ? (
                            <button
                              type="button"
                              className="btn-link"
                              onClick={() => onOpenAssignment(shiftId)}
                            >
                              <strong>{r.name}</strong>
                            </button>
                          ) : (
                            <strong>{r.name}</strong>
                          )}
                          <span className="tag">
                            {r.count} {runLabels[r.kind]}
                          </span>
                          {r.kind === "work" &&
                            r.count > policy.maxConsecutiveWorkdays && (
                              <span className="tag tag-warn">
                                Over the limit
                              </span>
                            )}
                        </div>
                        <span className="fine-print">
                          {dayTitle(r.start)} – {dayTitle(r.end)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </details>
            ) : (
              <p className="fine-print">
                No one works the last day of one and the first day of the next.
              </p>
            )}
            {Array.from(weeks, ([date, totals]) => {
              const staff = [...totals.values()];
              const weekEnd = moveDate(date, 6);
              const partial = knownStart > date || knownEnd < weekEnd;
              const over = staff.filter(isOvertime).length;
              return (
                <details
                  key={date}
                  className="boundary-details"
                  open={over > 0}
                >
                  <summary>
                    Week of {dayTitle(date)}, {over} over{" "}
                    {formatHours(threshold)}
                  </summary>
                  {partial && (
                    <p className="fine-print">
                      Only {dayTitle(knownStart > date ? knownStart : date)} –{" "}
                      {dayTitle(knownEnd < weekEnd ? knownEnd : weekEnd)} is
                      counted.
                    </p>
                  )}
                  {staff.length === 0 ? (
                    <p className="fine-print">No paid shifts on these days.</p>
                  ) : (
                    <div className="table-wrap boundary-ot-wrap">
                      <table className="data-table boundary-ot-table">
                        <thead>
                          <tr>
                            <th scope="col">Person</th>
                            <th scope="col" className="num">
                              This schedule
                            </th>
                            <th scope="col" className="num">
                              Other schedule
                            </th>
                            <th scope="col" className="num">
                              Total
                            </th>
                            <th scope="col">Over</th>
                          </tr>
                        </thead>
                        <tbody>
                          {staff.map((t, i) => {
                            const total = t.draft + t.final;
                            const shiftId = findBoundaryShift(
                              t.employeeId,
                              date,
                              weekEnd,
                            );
                            return (
                              <tr key={i}>
                                <td>
                                  {shiftId && onOpenAssignment ? (
                                    <button
                                      type="button"
                                      className="btn-link"
                                      onClick={() => onOpenAssignment(shiftId)}
                                    >
                                      <strong>{t.name}</strong>
                                    </button>
                                  ) : (
                                    <strong>{t.name}</strong>
                                  )}
                                </td>
                                <td className="num display">
                                  {formatHours(t.draft)}
                                </td>
                                <td className="num display">
                                  {formatHours(t.final)}
                                </td>
                                <td className="num display">
                                  <strong>{formatHours(total)}</strong>
                                </td>
                                <td>
                                  {isOvertime(t) ? (
                                    <span className="tag tag-warn">
                                      {formatHours(total - threshold)}
                                    </span>
                                  ) : (
                                    <span className="fine-print">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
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
