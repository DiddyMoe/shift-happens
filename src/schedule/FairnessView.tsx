import { lazy, Suspense, useMemo, useState } from "react";
import { formatHours } from "../lib/duration";
import { employmentLabels, holidayGroupLabels } from "../lib/employees";
import { displayLocalDate } from "../lib/localDate";
import type { FairnessRow, FairnessSummary } from "../lib/schedulingPolicy";

const FairnessHistory = lazy(() =>
  import("./FairnessHistory").then((m) => ({ default: m.FairnessHistory })),
);

type SortColumn =
  "name" | "hours" | "overtime" | "weekends" | "nights" | "holidays" | "pref";

export function FairnessView({
  summary,
  startDate,
  endDate,
  totalDays,
  filterText,
  onSelectStaff,
}: {
  summary: FairnessSummary;
  startDate?: string | undefined;
  endDate?: string | undefined;
  totalDays?: number | undefined;
  filterText: string;
  onSelectStaff: (displayName: string) => void;
}) {
  const [history, setHistory] = useState(false);
  const [sortBy, setSortBy] = useState<SortColumn>("name");
  const [sortAsc, setSortAsc] = useState(true);

  function toggleSort(col: SortColumn) {
    if (sortBy === col) setSortAsc((v) => !v);
    else {
      setSortBy(col);
      setSortAsc(col === "name");
    }
  }

  const rows = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const filtered = q
      ? summary.rows.filter((r) => r.displayName.toLowerCase().includes(q))
      : [...summary.rows];
    filtered.sort((a, b) => {
      let cmp = 0;
      switch (sortBy) {
        case "name":
          cmp = a.displayName.localeCompare(b.displayName);
          break;
        case "hours":
          cmp = a.paidMinutes - b.paidMinutes;
          break;
        case "overtime":
          cmp = a.overtimeMinutes - b.overtimeMinutes;
          break;
        case "weekends":
          cmp = a.weekendShifts - b.weekendShifts;
          break;
        case "nights":
          cmp = a.nightShifts - b.nightShifts;
          break;
        case "holidays":
          cmp = a.holidayShifts - b.holidayShifts;
          break;
        case "pref":
          cmp = (a.preferenceMatchPct ?? -1) - (b.preferenceMatchPct ?? -1);
          break;
      }
      if (cmp === 0) cmp = a.displayName.localeCompare(b.displayName);
      return sortAsc ? cmp : -cmp;
    });
    return filtered;
  }, [summary.rows, filterText, sortBy, sortAsc]);

  const maxWeekends = useMemo(
    () => Math.max(0, ...summary.rows.map((r) => r.weekendShifts)),
    [summary.rows],
  );
  const maxNights = useMemo(
    () => Math.max(0, ...summary.rows.map((r) => r.nightShifts)),
    [summary.rows],
  );

  const sortHeader = (col: SortColumn, label: string, numeric = false) => {
    const active = sortBy === col;
    return (
      <th
        scope="col"
        className={
          [numeric ? "is-num" : "", active ? "is-sorted" : ""]
            .filter(Boolean)
            .join(" ") || undefined
        }
        aria-sort={active ? (sortAsc ? "ascending" : "descending") : "none"}
      >
        <button
          type="button"
          className={`fairness-sort-btn${numeric ? " is-num" : ""}`}
          onClick={() => toggleSort(col)}
        >
          <span>{label}</span>
          <span aria-hidden="true" className="fairness-sort-caret">
            {active ? (sortAsc ? "↑" : "↓") : "↕"}
          </span>
        </button>
      </th>
    );
  };

  const renderHoursBar = (row: FairnessRow) => {
    const pct =
      row.targetMinutes && row.targetMinutes > 0
        ? Math.min(100, Math.round((row.paidMinutes / row.targetMinutes) * 100))
        : row.paidMinutes > 0
          ? 100
          : 0;
    const tone =
      row.overtimeMinutes > 0 ? "is-danger" : row.underMinimum ? "is-warn" : "";
    return (
      <div className="fairness-hours-cell">
        <div className="fairness-hours-text">
          <strong>{formatHours(row.paidMinutes)}</strong>
          {row.targetMinutes !== null && (
            <span className="muted"> / {formatHours(row.targetMinutes)}</span>
          )}
          <span className="muted">
            {" "}
            ({row.shiftCount} {row.shiftCount === 1 ? "shift" : "shifts"})
          </span>
        </div>
        {row.underMinimum && (
          <span className="tag tag-warn">
            Below minimum in a complete period
          </span>
        )}
        {row.targetMinutes !== null && (
          <div className="staff-hours-track" aria-hidden="true">
            <div
              className={`staff-hours-fill ${tone}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        )}
      </div>
    );
  };

  const weekendSpread = summary.maxWeekends - summary.minWeekends;

  return (
    <div className="fairness-view">
      {history && (
        <Suspense fallback={<p role="status">Loading history…</p>}>
          <FairnessHistory
            initialEnd={endDate}
            onClose={() => setHistory(false)}
          />
        </Suspense>
      )}
      {startDate && endDate && (
        <div className="fairness-scope-bar">
          <button className="btn btn-sm" onClick={() => setHistory(true)}>
            Fairness history…
          </button>
          <span className="tag fairness-scope-pill">
            Scope: Full schedule ·{" "}
            <span className="display">
              {displayLocalDate(startDate)} – {displayLocalDate(endDate)}
            </span>
            {totalDays
              ? ` (${totalDays} ${totalDays === 1 ? "day" : "days"})`
              : ""}
          </span>
          <span className="fine-print">
            Click any staff member to filter the board to their shifts.
          </span>
        </div>
      )}
      <div className="fairness-kpis" aria-label="Schedule fairness summary">
        <div className="fairness-kpi">
          <span className="fairness-kpi-label">Coverage filled</span>
          <strong className="fairness-kpi-value">{summary.coveragePct}%</strong>
          <span className="fairness-kpi-sub">
            {summary.filledSlots} of {summary.totalSlots} slots filled
          </span>
        </div>
        <div className="fairness-kpi">
          <span className="fairness-kpi-label">Scheduled overtime</span>
          <strong
            className={`fairness-kpi-value${summary.totalOvertimeMinutes > 0 ? " is-danger" : " is-ok"}`}
          >
            {formatHours(summary.totalOvertimeMinutes)}
          </strong>
          <span className="fairness-kpi-sub">
            {summary.totalOvertimeMinutes > 0
              ? "Across all workweeks in schedule"
              : "Zero weekly overtime"}
          </span>
        </div>
        <div className="fairness-kpi">
          <span className="fairness-kpi-label">Weekend spread</span>
          <strong className="fairness-kpi-value">
            {summary.minWeekends}–{summary.maxWeekends}
          </strong>
          <span className="fairness-kpi-sub">
            Min–max weekend shifts per eligible staff
          </span>
        </div>
        <div className="fairness-kpi">
          <span className="fairness-kpi-label">Preference match</span>
          <strong className="fairness-kpi-value">
            {summary.overallPreferencePct !== null
              ? `${summary.overallPreferencePct}%`
              : "—"}
          </strong>
          <span className="fairness-kpi-sub">
            Preferred time-of-day shifts honored
          </span>
        </div>
      </div>

      <div className="fairness-table-wrap">
        <table className="fairness-table">
          <caption className="visually-hidden">
            Staff workload, overtime, weekend, night, and preference equity
          </caption>
          <thead>
            <tr>
              {sortHeader("name", "Staff member")}
              <th scope="col">Status</th>
              {sortHeader("hours", "Scheduled / Target")}
              {sortHeader("overtime", "Overtime", true)}
              {sortHeader("weekends", "Weekends", true)}
              {sortHeader("nights", "Nights", true)}
              {sortHeader("holidays", "Holidays", true)}
              {sortHeader("pref", "Pref match", true)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const wkPct =
                maxWeekends > 0
                  ? Math.round((row.weekendShifts / maxWeekends) * 100)
                  : 0;
              const ntPct =
                maxNights > 0
                  ? Math.round((row.nightShifts / maxNights) * 100)
                  : 0;
              const isWeekendOutlier =
                weekendSpread >= 2 &&
                row.weekendShifts === summary.maxWeekends &&
                row.weekendShifts > 0;
              return (
                <tr
                  key={row.employeeId}
                  className="fairness-row"
                  onClick={() => onSelectStaff(row.displayName)}
                >
                  <th scope="row">
                    <button
                      type="button"
                      className="btn-link fairness-staff-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectStaff(row.displayName);
                      }}
                    >
                      {row.displayName}
                    </button>
                    {row.holidayGroup && row.holidayGroup !== "none" && (
                      <span className="fairness-group-pill">
                        {holidayGroupLabels[row.holidayGroup]}
                      </span>
                    )}
                  </th>
                  <td>
                    <span className="tag">
                      {row.employmentType
                        ? employmentLabels[row.employmentType]
                        : "Staff"}
                    </span>
                  </td>
                  <td>{renderHoursBar(row)}</td>
                  <td className="is-num">
                    {row.overtimeMinutes > 0 ? (
                      <span className="tag tag-danger display">
                        +{formatHours(row.overtimeMinutes)}
                      </span>
                    ) : (
                      <span className="muted display">0h</span>
                    )}
                  </td>
                  <td className="is-num">
                    <div className="fairness-metric-cell">
                      <div className="fairness-micro-track" aria-hidden="true">
                        <div
                          className={`fairness-micro-fill${isWeekendOutlier ? " is-warn" : ""}`}
                          style={{ width: `${wkPct}%` }}
                        />
                      </div>
                      <span
                        className={`display${isWeekendOutlier ? " fairness-outlier" : row.weekendShifts === 0 ? " muted" : ""}`}
                      >
                        {row.weekendShifts}
                      </span>
                    </div>
                  </td>
                  <td className="is-num">
                    <div className="fairness-metric-cell">
                      <div className="fairness-micro-track" aria-hidden="true">
                        <div
                          className="fairness-micro-fill is-night"
                          style={{ width: `${ntPct}%` }}
                        />
                      </div>
                      <span
                        className={`display${row.nightShifts === 0 ? " muted" : ""}`}
                      >
                        {row.nightShifts}
                      </span>
                    </div>
                  </td>
                  <td className="is-num display">
                    <span
                      className={row.holidayShifts === 0 ? "muted" : undefined}
                    >
                      {row.holidayShifts}
                    </span>
                  </td>
                  <td className="is-num">
                    {row.preferenceMatchPct !== null ? (
                      <span
                        className={`tag display ${row.preferenceMatchPct >= 80 ? "tag-ok" : row.preferenceMatchPct >= 50 ? "tag-warn" : "tag-danger"}`}
                      >
                        {row.preferenceMatchPct}%
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="muted">
                  No staff match the current filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="fine-print">
        Click any staff member to filter the Staffing Board to their shifts.
        Totals include active employees with zero shifts and count this schedule
        only.
      </p>
    </div>
  );
}
