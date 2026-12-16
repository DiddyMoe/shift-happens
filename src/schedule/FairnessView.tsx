import { lazy, Suspense, useMemo, useState } from "react";
import { formatHours } from "../lib/duration";
import { employmentLabels, holidayGroupLabels } from "../lib/employees";
import { displayLocalDate } from "../lib/localDate";
import {
  shiftShare,
  type FairnessRow,
  type FairnessSummary,
} from "../lib/schedulingPolicy";

const FairnessHistory = lazy(() =>
  import("./FairnessHistory").then((m) => ({ default: m.FairnessHistory })),
);

type SortColumn =
  | "name"
  | "hours"
  | "overtime"
  | "weekends"
  | "nights"
  | "holidays"
  | "pref"
  | "strain";

// A target covers only complete periods; compare it with their hours.
function loadMinutes(row: FairnessRow) {
  return row.targetPeriodPaidMinutes ?? row.paidMinutes;
}

function strainScore(row: FairnessRow): number {
  return (
    row.quickTurnarounds * 100 +
    (row.maxNightStreak >= 3 ? row.maxNightStreak * 10 : 0) +
    row.maxConsecutiveDays
  );
}

function strainSummary(row: FairnessRow): {
  label: string;
  tone: "danger" | "warn" | "ok" | "muted";
  detail: string;
} {
  if (row.shiftCount === 0) {
    return { label: "—", tone: "muted", detail: "No scheduled shifts" };
  }
  if (row.quickTurnarounds > 0) {
    const shortest =
      row.shortestQuickTurnaroundMinutes !== null
        ? formatHours(row.shortestQuickTurnaroundMinutes)
        : "short";
    return {
      label: `⚡ ${shortest} rest${row.quickTurnarounds > 1 ? ` ×${row.quickTurnarounds}` : ""}`,
      tone: "danger",
      detail: `${row.quickTurnarounds} quick turnaround${row.quickTurnarounds === 1 ? "" : "s"} · max ${row.maxConsecutiveDays} consecutive days`,
    };
  }
  if (row.maxNightStreak >= 3) {
    return {
      label: `☾ ${row.maxNightStreak} nights`,
      tone: "warn",
      detail: `${row.maxNightStreak} consecutive night shifts · max ${row.maxConsecutiveDays}d streak`,
    };
  }
  if (row.maxConsecutiveDays >= 5) {
    return {
      label: `${row.maxConsecutiveDays}d streak`,
      tone: "warn",
      detail: `${row.maxConsecutiveDays} consecutive working days`,
    };
  }
  return {
    label:
      row.maxConsecutiveDays > 0 ? `Max ${row.maxConsecutiveDays}d` : "Low",
    tone: "ok",
    detail: `No quick turnarounds · max ${row.maxConsecutiveDays} consecutive days`,
  };
}

interface DotItem {
  readonly id: string;
  readonly name: string;
  readonly value: number;
  readonly display: string;
  readonly tone: "ok" | "warn" | "danger" | "marker" | "muted";
}

function DistributionStrip({
  items,
  maxVal,
  refVal,
  refLabel,
  leftLabel,
  rightLabel,
  focusedId,
  onFocus,
}: {
  items: readonly DotItem[];
  maxVal: number;
  refVal: number | null;
  refLabel: string;
  leftLabel: string;
  rightLabel: string;
  focusedId: string | null;
  onFocus: (id: string | null) => void;
}) {
  const safeMax = Math.max(1, maxVal);
  const refPct =
    refVal !== null
      ? Math.max(4, Math.min(96, (refVal / safeMax) * 100))
      : null;
  return (
    <div className="fairness-strip-wrap">
      <div className="fairness-strip-track" role="group" aria-label={refLabel}>
        <span className="fairness-strip-rail" aria-hidden="true" />
        {refPct !== null && (
          <span
            className="fairness-strip-ref"
            style={{ left: `${refPct}%` }}
            title={refLabel}
            aria-hidden="true"
          />
        )}
        {items.map((item, idx) => {
          const pct = Math.max(4, Math.min(96, (item.value / safeMax) * 100));
          const active = focusedId === item.id;
          const jitter = idx % 2 === 0 ? -3 : 3;
          return (
            <button
              key={item.id}
              type="button"
              className={`fairness-dot is-${item.tone}${active ? " is-active" : ""}`}
              style={{
                left: `${pct}%`,
                top: `calc(50% + ${jitter}px)`,
              }}
              aria-pressed={active}
              title={`${item.name}: ${item.display}`}
              aria-label={`${item.name}: ${item.display}`}
              onClick={() => onFocus(active ? null : item.id)}
            />
          );
        })}
      </div>
      <div className="fairness-strip-axis">
        <span>{leftLabel}</span>
        <span>{refLabel}</span>
        <span>{rightLabel}</span>
      </div>
    </div>
  );
}

export function FairnessView({
  summary,
  startDate,
  endDate,
  totalDays,
  filterText,
  matchingStaff,
  onSelectStaff,
}: {
  summary: FairnessSummary;
  startDate?: string | undefined;
  endDate?: string | undefined;
  totalDays?: number | undefined;
  filterText: string;
  matchingStaff: ReadonlySet<string> | null;
  onSelectStaff: (row: FairnessRow) => void;
}) {
  const [history, setHistory] = useState<"history" | "coverage" | null>(null);
  const [sortBy, setSortBy] = useState<SortColumn>("name");
  const [sortAsc, setSortAsc] = useState(true);
  const [focusedStaffId, setFocusedStaffId] = useState<string | null>(null);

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
      ? summary.rows.filter(
          (r) =>
            matchingStaff?.has(r.employeeId) ||
            r.displayName.toLowerCase().includes(q),
        )
      : [...summary.rows];
    filtered.sort((a, b) => {
      let cmp = 0;
      switch (sortBy) {
        case "name":
          cmp = a.displayName.localeCompare(b.displayName);
          break;
        case "hours":
          cmp = loadMinutes(a) - loadMinutes(b);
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
        case "strain":
          cmp = strainScore(a) - strainScore(b);
          break;
      }
      if (cmp === 0) cmp = a.displayName.localeCompare(b.displayName);
      return sortAsc ? cmp : -cmp;
    });
    return filtered;
  }, [summary.rows, filterText, matchingStaff, sortBy, sortAsc]);

  const benchmarks = useMemo(() => {
    const wkRows = summary.rows.filter((r) => r.weekendEligible);
    const avgWeekends = wkRows.length
      ? wkRows.reduce((s, r) => s + r.weekendShifts, 0) / wkRows.length
      : 0;
    const maxWeekends = Math.max(
      1,
      ...summary.rows.map((r) => r.weekendShifts),
    );
    const nightRows = summary.rows.filter((r) => r.nightShifts > 0);
    const avgNights = nightRows.length
      ? nightRows.reduce((s, r) => s + r.nightShifts, 0) / nightRows.length
      : 0;
    const maxNights = Math.max(1, ...summary.rows.map((r) => r.nightShifts));
    const maxHours = Math.max(
      60,
      ...summary.rows.map((r) =>
        Math.max(r.paidMinutes, r.targetPaidMinutes ?? 0),
      ),
    );
    const quickTurnTotal = summary.rows.reduce(
      (sum, r) => sum + r.quickTurnarounds,
      0,
    );
    return {
      avgWeekends,
      maxWeekends,
      avgNights,
      maxNights,
      maxHours,
      quickTurnTotal,
    };
  }, [summary.rows]);

  const weekendDots = useMemo<readonly DotItem[]>(() => {
    const { weekendRange } = summary;
    return summary.rows
      .filter((r) => r.weekendEligible)
      .map((r) => {
        const outlier =
          weekendRange !== null &&
          weekendRange.max - weekendRange.min >= 2 &&
          r.weekendShifts === weekendRange.max;
        return {
          id: r.employeeId,
          name: r.displayName,
          value: r.weekendShifts,
          display: `${r.weekendShifts} weekend ${r.weekendShifts === 1 ? "shift" : "shifts"}`,
          tone: outlier ? "danger" : r.weekendShifts === 0 ? "muted" : "marker",
        };
      });
  }, [summary]);

  const loadDots = useMemo<readonly DotItem[]>(() => {
    return summary.rows
      .filter((r) => r.targetPaidMinutes && r.targetPaidMinutes > 0)
      .map((r) => {
        const paid = loadMinutes(r);
        const pct = Math.round(
          (paid / Math.max(1, r.targetPaidMinutes!)) * 100,
        );
        return {
          id: r.employeeId,
          name: r.displayName,
          value: Math.min(125, pct),
          display: `${pct}% of target (${formatHours(paid)} / ${formatHours(r.targetPaidMinutes!)})`,
          tone:
            r.overtimeMinutes > 0 ? "danger" : r.minimum?.under ? "warn" : "ok",
        };
      });
  }, [summary.rows]);

  const prefDots = useMemo<readonly DotItem[]>(() => {
    return summary.rows
      .filter((r) => r.preferenceMatchPct !== null)
      .map((r) => ({
        id: r.employeeId,
        name: r.displayName,
        value: r.preferenceMatchPct!,
        display: `${r.preferenceMatchPct}% preferred shifts`,
        tone:
          r.preferenceMatchPct! >= 80
            ? "ok"
            : r.preferenceMatchPct! >= 50
              ? "warn"
              : "danger",
      }));
  }, [summary.rows]);

  const sortHeader = (
    col: SortColumn,
    label: string,
    numeric = false,
    sub?: string,
  ) => {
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
          <span>
            {label}
            {sub && <small className="fairness-col-ref"> {sub}</small>}
          </span>
          <span aria-hidden="true" className="fairness-sort-caret">
            {active ? (sortAsc ? "↑" : "↓") : "↕"}
          </span>
        </button>
      </th>
    );
  };

  const renderHours = (row: FairnessRow) => {
    const m = row.minimum;
    const paid = loadMinutes(row);
    const scale =
      row.targetPaidMinutes && row.targetPaidMinutes > 0
        ? Math.round(row.targetPaidMinutes * 1.2)
        : benchmarks.maxHours;
    const fillPct = Math.min(100, Math.round((paid / scale) * 100));
    const targetTick =
      row.targetPaidMinutes && row.targetPaidMinutes > 0
        ? Math.round((row.targetPaidMinutes / scale) * 100)
        : null;
    const tone =
      row.overtimeMinutes > 0 ? "is-danger" : m?.under ? "is-warn" : "is-ok";
    return (
      <div className="fairness-hours-cell">
        <div
          className="fairness-hours-text"
          title={
            paid === row.paidMinutes
              ? undefined
              : `${formatHours(row.paidMinutes)} in the whole schedule. The target covers full ${m?.weekly === false ? "two-week periods" : "weeks"} only.`
          }
        >
          <strong>{formatHours(paid)}</strong>
          <span className="muted">
            {" "}
            {row.targetPaidMinutes
              ? `/ ${formatHours(row.targetPaidMinutes)}`
              : `(${row.shiftCount} ${row.shiftCount === 1 ? "shift" : "shifts"})`}
          </span>
        </div>
        <div className="fairness-ref-track" aria-hidden="true">
          <span
            className={`fairness-ref-fill ${tone}`}
            style={{ width: `${fillPct}%` }}
          />
          {targetTick !== null && (
            <span
              className="fairness-ref-tick"
              style={{ left: `${targetTick}%` }}
            />
          )}
        </div>
        {m?.under && (
          <span className="fairness-min-note">
            Met in {m.met}/{m.count} {m.weekly ? "wk" : "2-wk"}
          </span>
        )}
      </div>
    );
  };

  const { weekendRange } = summary;
  const focusedName = focusedStaffId
    ? summary.rows.find((r) => r.employeeId === focusedStaffId)?.displayName
    : null;

  return (
    <div className="fairness-view">
      {history && (
        <Suspense fallback={<p role="status">Loading history…</p>}>
          <FairnessHistory
            mode={history}
            initialEnd={endDate}
            onClose={() => setHistory(null)}
          />
        </Suspense>
      )}
      {startDate && endDate && (
        <div className="fairness-scope-bar">
          <div className="cluster">
            <button
              className="btn btn-sm"
              onClick={() => setHistory("history")}
            >
              Fairness history…
            </button>
            <button
              className="btn btn-sm"
              onClick={() => setHistory("coverage")}
            >
              Coverage history…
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
          </div>
          <span className="fine-print">
            {focusedName ? (
              <>
                Highlighting <strong>{focusedName}</strong> across strips ·{" "}
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => setFocusedStaffId(null)}
                >
                  Clear
                </button>
              </>
            ) : (
              "Click any dot to cross-highlight staff, or click a name to jump to their shifts."
            )}
          </span>
        </div>
      )}
      <div className="fairness-kpis" aria-label="Schedule fairness summary">
        <div className="fairness-kpi">
          <div className="fairness-kpi-top">
            <span className="fairness-kpi-label">Coverage &amp; OT</span>
            <strong
              className={`fairness-kpi-value${summary.totalOvertimeMinutes > 0 ? " is-danger" : " is-ok"}`}
            >
              {summary.coveragePct}%
            </strong>
          </div>
          <span className="fairness-kpi-sub">
            {summary.filledSlots}/{summary.totalSlots} filled ·{" "}
            {summary.totalOvertimeMinutes > 0
              ? `${formatHours(summary.totalOvertimeMinutes)} OT`
              : "0h OT"}
            {benchmarks.quickTurnTotal > 0
              ? ` · ${benchmarks.quickTurnTotal} short rest`
              : ""}
          </span>
          {loadDots.length > 0 && (
            <DistributionStrip
              items={loadDots}
              maxVal={125}
              refVal={100}
              refLabel="100% target ┆"
              leftLabel="Under"
              rightLabel="OT"
              focusedId={focusedStaffId}
              onFocus={setFocusedStaffId}
            />
          )}
        </div>

        <div className="fairness-kpi">
          <div className="fairness-kpi-top">
            <span className="fairness-kpi-label">Weekend equity</span>
            <strong className="fairness-kpi-value">
              {weekendRange ? `${weekendRange.min}–${weekendRange.max}` : "—"}
            </strong>
          </div>
          <span className="fairness-kpi-sub">
            {weekendDots.length > 0
              ? `Avg ${benchmarks.avgWeekends.toFixed(1)} weekend shifts across ${weekendDots.length} eligible staff`
              : "No active staff eligible for weekends"}
          </span>
          {weekendDots.length > 0 && (
            <DistributionStrip
              items={weekendDots}
              maxVal={benchmarks.maxWeekends}
              refVal={benchmarks.avgWeekends}
              refLabel={`Avg ${benchmarks.avgWeekends.toFixed(1)} ┆`}
              leftLabel="0"
              rightLabel={`${benchmarks.maxWeekends}`}
              focusedId={focusedStaffId}
              onFocus={setFocusedStaffId}
            />
          )}
        </div>

        <div className="fairness-kpi">
          <div className="fairness-kpi-top">
            <span className="fairness-kpi-label">Preference match</span>
            <strong className="fairness-kpi-value">
              {summary.overallPreferencePct !== null
                ? `${summary.overallPreferencePct}%`
                : "—"}
            </strong>
          </div>
          <span className="fairness-kpi-sub">
            {prefDots.length > 0
              ? `Honored across ${prefDots.length} staff with shift preferences`
              : "No time-of-day preferences configured"}
          </span>
          {prefDots.length > 0 && (
            <DistributionStrip
              items={prefDots}
              maxVal={100}
              refVal={summary.overallPreferencePct}
              refLabel={`Team ${summary.overallPreferencePct ?? 0}% ┆`}
              leftLabel="0%"
              rightLabel="100%"
              focusedId={focusedStaffId}
              onFocus={setFocusedStaffId}
            />
          )}
        </div>
      </div>

      <div className="fairness-table-wrap">
        <table className="fairness-table">
          <caption className="visually-hidden">
            Staff workload, overtime, weekend, night, preference, and circadian
            rest equity
          </caption>
          <thead>
            <tr>
              {sortHeader("name", "Staff member")}
              <th scope="col">Status</th>
              {sortHeader("hours", "Target load", false, "┆100%")}
              {sortHeader("overtime", "Overtime", true)}
              {sortHeader("weekends", "Weekends", true, "┆avg")}
              {sortHeader("nights", "Nights", true, "┆avg")}
              {sortHeader("holidays", "Holidays", true)}
              {sortHeader("pref", "Pref", true)}
              {sortHeader("strain", "Rest & strain")}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const wkBarPct = Math.min(
                100,
                (row.weekendShifts / benchmarks.maxWeekends) * 100,
              );
              const wkAvgPct = Math.min(
                100,
                (benchmarks.avgWeekends / benchmarks.maxWeekends) * 100,
              );
              const ntBarPct = Math.min(
                100,
                (row.nightShifts / benchmarks.maxNights) * 100,
              );
              const ntAvgPct = Math.min(
                100,
                (benchmarks.avgNights / benchmarks.maxNights) * 100,
              );
              const isWeekendOutlier =
                row.weekendEligible &&
                weekendRange &&
                weekendRange.max - weekendRange.min >= 2 &&
                row.weekendShifts === weekendRange.max;
              const isFocused = focusedStaffId === row.employeeId;
              const strain = strainSummary(row);
              return (
                <tr
                  key={row.employeeId}
                  className={`fairness-row${isFocused ? " is-focused" : ""}`}
                  onClick={() => onSelectStaff(row)}
                >
                  <th scope="row">
                    <button
                      type="button"
                      className="btn-link fairness-staff-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectStaff(row);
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
                  <td>{renderHours(row)}</td>
                  <td className="is-num">
                    {row.overtimeMinutes > 0 ? (
                      <span className="tag tag-danger display">
                        +{formatHours(row.overtimeMinutes)}
                      </span>
                    ) : (
                      <span className="muted display">{formatHours(0)}</span>
                    )}
                  </td>
                  <td className="is-num">
                    <div className="fairness-metric-cell">
                      <div
                        className="fairness-ref-track is-metric"
                        aria-hidden="true"
                      >
                        <span
                          className={`fairness-ref-fill${isWeekendOutlier ? " is-warn" : " is-marker"}`}
                          style={{ width: `${wkBarPct}%` }}
                        />
                        {benchmarks.avgWeekends > 0 && (
                          <span
                            className="fairness-ref-tick is-dashed"
                            style={{ left: `${wkAvgPct}%` }}
                          />
                        )}
                      </div>
                      <span
                        className={`display${isWeekendOutlier ? " fairness-outlier" : row.weekendShifts === 0 ? " muted" : ""}`}
                        title={
                          row.shiftCount
                            ? `${shiftShare(row.weekendShifts, row.shiftCount)} of scheduled shifts`
                            : undefined
                        }
                      >
                        {row.weekendShifts}
                      </span>
                    </div>
                  </td>
                  <td className="is-num">
                    <div className="fairness-metric-cell">
                      <div
                        className="fairness-ref-track is-metric"
                        aria-hidden="true"
                      >
                        <span
                          className="fairness-ref-fill is-night"
                          style={{ width: `${ntBarPct}%` }}
                        />
                        {benchmarks.avgNights > 0 && (
                          <span
                            className="fairness-ref-tick is-dashed"
                            style={{ left: `${ntAvgPct}%` }}
                          />
                        )}
                      </div>
                      <span
                        className={`display${row.nightShifts === 0 ? " muted" : ""}`}
                        title={
                          row.shiftCount
                            ? `${shiftShare(row.nightShifts, row.shiftCount)} of scheduled shifts`
                            : undefined
                        }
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
                  <td>
                    <span
                      className={`fairness-strain-pill is-${strain.tone}`}
                      title={strain.detail}
                    >
                      {strain.label}
                    </span>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="muted">
                  No staff match the current filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="fine-print">
        Totals include active employees with zero shifts and count this schedule
        only. Dashed ticks mark team averages; solid ticks mark 100% period
        target.
      </p>
    </div>
  );
}
