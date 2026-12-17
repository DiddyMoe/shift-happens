import { lazy, Suspense, useMemo, useState, type RefObject } from "react";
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

type CohortFilter = "all" | "full_time" | "part_time" | "prn" | "outliers";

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
      label: `${shortest} rest${row.quickTurnarounds > 1 ? ` ×${row.quickTurnarounds}` : ""}`,
      tone: "danger",
      detail: `${row.quickTurnarounds} quick turnaround${row.quickTurnarounds === 1 ? "" : "s"} · max ${row.maxConsecutiveDays} consecutive days`,
    };
  }
  if (row.maxNightStreak >= 3) {
    return {
      label: `${row.maxNightStreak} nights`,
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

function isWeekendOutlier(
  row: FairnessRow,
  range: FairnessSummary["weekendRange"],
) {
  return (
    row.weekendEligible &&
    range !== null &&
    range.max - range.min >= 2 &&
    row.weekendShifts === range.max
  );
}

// The Outliers count and the rows that filter shows must agree.
function isOutlier(row: FairnessRow, range: FairnessSummary["weekendRange"]) {
  return (
    row.overtimeMinutes > 0 ||
    row.quickTurnarounds > 0 ||
    Boolean(row.minimum?.under) ||
    isWeekendOutlier(row, range)
  );
}

function loadTone(row: FairnessRow): "danger" | "warn" | "ok" {
  return row.overtimeMinutes > 0
    ? "danger"
    : row.minimum?.under
      ? "warn"
      : "ok";
}

function preferenceTone(pct: number): "ok" | "warn" | "danger" {
  return pct >= 80 ? "ok" : pct >= 50 ? "warn" : "danger";
}

// One weekend or night count with its bar against the column max and a
// dashed tick at the team average.
function MetricCell({
  value,
  shifts,
  max,
  avg,
  fill,
  outlier = false,
}: {
  value: number;
  shifts: number;
  max: number;
  avg: number;
  fill: string;
  outlier?: boolean;
}) {
  return (
    <td className="is-num">
      <div className="fairness-metric-cell">
        <div className="fairness-ref-track is-metric" aria-hidden="true">
          <span
            className={`fairness-ref-fill ${fill}`}
            style={{ width: `${Math.min(100, (value / max) * 100)}%` }}
          />
          {avg > 0 && (
            <span
              className="fairness-ref-tick is-dashed"
              style={{ left: `${Math.min(100, (avg / max) * 100)}%` }}
            />
          )}
        </div>
        <span
          className={`display${outlier ? " fairness-outlier" : value === 0 ? " muted" : ""}`}
          title={
            shifts
              ? `${shiftShare(value, shifts)} of scheduled shifts`
              : undefined
          }
        >
          {value}
        </span>
      </div>
    </td>
  );
}

interface DotItem {
  readonly id: string;
  readonly name: string;
  readonly value: number;
  readonly display: string;
  readonly tone: "ok" | "warn" | "danger" | "marker" | "muted";
}

function DistributionStrip({
  label,
  items,
  maxVal,
  refVal,
  refLabel,
  leftLabel,
  rightLabel,
  focusedId,
  onFocus,
}: {
  label: string;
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
      <div className="fairness-strip-track" role="group" aria-label={label}>
        <span className="fairness-strip-rail" aria-hidden="true" />
        {refPct !== null && (
          <span
            className="fairness-strip-ref"
            style={{ left: `${refPct}%` }}
            title={refLabel}
            aria-hidden="true"
          />
        )}
        {(() => {
          const buckets = new Map<number, number>();
          const totals = new Map<number, number>();
          for (const item of items) {
            const bucket = Math.round(
              Math.max(4, Math.min(96, (item.value / safeMax) * 100)) / 3,
            );
            totals.set(bucket, (totals.get(bucket) ?? 0) + 1);
          }
          return items.map((item) => {
            const pct = Math.max(4, Math.min(96, (item.value / safeMax) * 100));
            const bucket = Math.round(pct / 3);
            const indexInBucket = buckets.get(bucket) ?? 0;
            buckets.set(bucket, indexInBucket + 1);
            const bucketTotal = totals.get(bucket) ?? 1;
            const centered = indexInBucket - (bucketTotal - 1) / 2;
            const spreadY =
              bucketTotal === 1
                ? 0
                : Math.max(-7, Math.min(7, ((indexInBucket % 3) - 1) * 5));
            const spreadX =
              bucketTotal <= 1 ? 0 : Math.max(-10, Math.min(10, centered * 4));
            const active = focusedId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`fairness-dot is-${item.tone}${active ? " is-active" : ""}`}
                style={{
                  left: `calc(${pct}% + ${spreadX}px)`,
                  top: `calc(50% + ${spreadY}px)`,
                }}
                aria-pressed={active}
                title={`${item.name}: ${item.display}`}
                aria-label={`${item.name}: ${item.display}`}
                onClick={() => onFocus(active ? null : item.id)}
              />
            );
          });
        })()}
      </div>
      {/* A visual legend: the group's label carries the reference value and
          each dot names its own value. */}
      <div className="fairness-strip-axis" aria-hidden="true">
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
  onFilterChange,
  filterInputRef,
  matchingStaff,
  onSelectStaff,
}: {
  summary: FairnessSummary;
  startDate?: string | undefined;
  endDate?: string | undefined;
  totalDays?: number | undefined;
  filterText: string;
  onFilterChange?: ((text: string) => void) | undefined;
  filterInputRef?: RefObject<HTMLInputElement | null> | undefined;
  matchingStaff: ReadonlySet<string> | null;
  onSelectStaff: (row: FairnessRow) => void;
}) {
  const [history, setHistory] = useState<"history" | "coverage" | null>(null);
  const [sortBy, setSortBy] = useState<SortColumn>("name");
  const [sortAsc, setSortAsc] = useState(true);
  const [focusedStaffId, setFocusedStaffId] = useState<string | null>(null);
  const [cohort, setCohort] = useState<CohortFilter>("all");

  const cohortCounts = useMemo(() => {
    let ft = 0;
    let pt = 0;
    let prn = 0;
    let outliers = 0;
    for (const r of summary.rows) {
      if (r.employmentType === "full_time") ft++;
      else if (r.employmentType === "part_time") pt++;
      else if (r.employmentType === "prn") prn++;
      if (isOutlier(r, summary.weekendRange)) outliers++;
    }
    return { total: summary.rows.length, ft, pt, prn, outliers };
  }, [summary.rows, summary.weekendRange]);

  const cohortRows = useMemo(() => {
    if (cohort === "all") return summary.rows;
    if (cohort === "outliers") {
      return summary.rows.filter((r) => isOutlier(r, summary.weekendRange));
    }
    return summary.rows.filter((r) => r.employmentType === cohort);
  }, [summary.rows, summary.weekendRange, cohort]);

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
      ? cohortRows.filter(
          (r) =>
            matchingStaff?.has(r.employeeId) ||
            r.displayName.toLowerCase().includes(q),
        )
      : [...cohortRows];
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
  }, [cohortRows, filterText, matchingStaff, sortBy, sortAsc]);

  const benchmarks = useMemo(() => {
    const wkRows = cohortRows.filter((r) => r.weekendEligible);
    const avgWeekends = wkRows.length
      ? wkRows.reduce((s, r) => s + r.weekendShifts, 0) / wkRows.length
      : 0;
    const maxWeekends = Math.max(1, ...cohortRows.map((r) => r.weekendShifts));
    const nightRows = cohortRows.filter((r) => r.nightShifts > 0);
    const avgNights = nightRows.length
      ? nightRows.reduce((s, r) => s + r.nightShifts, 0) / nightRows.length
      : 0;
    const maxNights = Math.max(1, ...cohortRows.map((r) => r.nightShifts));
    const maxHours = Math.max(
      60,
      ...cohortRows.map((r) =>
        Math.max(r.paidMinutes, r.targetPaidMinutes ?? 0),
      ),
    );
    const quickTurnTotal = cohortRows.reduce(
      (sum, r) => sum + r.quickTurnarounds,
      0,
    );
    const overtimeMinutes = cohortRows.reduce(
      (sum, r) => sum + r.overtimeMinutes,
      0,
    );
    const cohortWeekendRange = wkRows.length
      ? {
          min: Math.min(...wkRows.map((r) => r.weekendShifts)),
          max: Math.max(...wkRows.map((r) => r.weekendShifts)),
        }
      : null;
    const prefRows = cohortRows.filter((r) => r.preferenceMatchPct !== null);
    const cohortPreferencePct = prefRows.length
      ? Math.round(
          prefRows.reduce((sum, r) => sum + r.preferenceMatchPct!, 0) /
            prefRows.length,
        )
      : null;
    return {
      avgWeekends,
      maxWeekends,
      avgNights,
      maxNights,
      maxHours,
      quickTurnTotal,
      overtimeMinutes,
      cohortWeekendRange,
      cohortPreferencePct,
    };
  }, [cohortRows]);

  // Weekend outliers follow the selected peer group. The Outliers filter is
  // defined against the whole team, so it keeps the team range: the rows it
  // shows must stay flagged.
  const outlierWeekendRange =
    cohort === "all" || cohort === "outliers"
      ? summary.weekendRange
      : benchmarks.cohortWeekendRange;

  const weekendDots = useMemo<readonly DotItem[]>(() => {
    return cohortRows
      .filter((r) => r.weekendEligible)
      .map((r) => ({
        id: r.employeeId,
        name: r.displayName,
        value: r.weekendShifts,
        display: `${r.weekendShifts} weekend ${r.weekendShifts === 1 ? "shift" : "shifts"}`,
        tone: isWeekendOutlier(r, outlierWeekendRange)
          ? "danger"
          : r.weekendShifts === 0
            ? "muted"
            : "marker",
      }));
  }, [cohortRows, outlierWeekendRange]);

  const loadDots = useMemo<readonly DotItem[]>(() => {
    return cohortRows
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
          tone: loadTone(r),
        };
      });
  }, [cohortRows]);

  const prefDots = useMemo<readonly DotItem[]>(() => {
    return cohortRows
      .filter((r) => r.preferenceMatchPct !== null)
      .map((r) => ({
        id: r.employeeId,
        name: r.displayName,
        value: r.preferenceMatchPct!,
        display: `${r.preferenceMatchPct}% preferred shifts`,
        tone: preferenceTone(r.preferenceMatchPct!),
      }));
  }, [cohortRows]);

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
            {sub && (
              <small className="fairness-col-ref" aria-hidden="true">
                {" "}
                {sub}
              </small>
            )}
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
    const tone = `is-${loadTone(row)}`;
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

  const shownWeekendRange =
    cohort === "all" ? summary.weekendRange : benchmarks.cohortWeekendRange;
  const prefRef =
    cohort === "all"
      ? summary.overallPreferencePct
      : benchmarks.cohortPreferencePct;
  const focusedName = focusedStaffId
    ? summary.rows.find((r) => r.employeeId === focusedStaffId)?.displayName
    : null;

  return (
    <div className="fairness-view">
      {history && (
        <Suspense
          fallback={
            <p className="status-line" role="status">
              Loading history…
            </p>
          }
        >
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
              Scope: full schedule ·{" "}
              <span className="display">
                {displayLocalDate(startDate)} – {displayLocalDate(endDate)}
              </span>
              {totalDays
                ? ` (${totalDays} ${totalDays === 1 ? "day" : "days"})`
                : ""}
            </span>
          </div>
          <div className="cluster">
            {onFilterChange && (
              <input
                ref={filterInputRef}
                type="search"
                className="board-filter-input"
                aria-label="Filter staff"
                placeholder="Filter staff… (/)"
                value={filterText}
                onChange={(e) => onFilterChange(e.target.value)}
              />
            )}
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
                "Click a dot to cross-highlight, or a name to jump to shifts."
              )}
            </span>
          </div>
        </div>
      )}
      <div
        className="pill-row"
        role="group"
        aria-label="Filter fairness by peer group"
        style={{ marginBottom: 10 }}
      >
        {(
          [
            ["all", `All staff (${cohortCounts.total})`],
            ["full_time", `${employmentLabels.full_time} (${cohortCounts.ft})`],
            ["part_time", `${employmentLabels.part_time} (${cohortCounts.pt})`],
            ["prn", `${employmentLabels.prn} (${cohortCounts.prn})`],
            ["outliers", `Outliers (${cohortCounts.outliers})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="pill"
            aria-pressed={cohort === key}
            onClick={() => {
              setCohort(key);
              setFocusedStaffId(null);
            }}
          >
            {label}
          </button>
        ))}
        {cohort !== "all" && (
          <span className="fine-print" style={{ marginLeft: 4 }}>
            {cohort === "outliers"
              ? "Averages use these staff. Outliers are judged against the whole team."
              : "Averages and weekend outliers use this group."}
          </span>
        )}
      </div>

      <div className="fairness-kpis" aria-label="Schedule fairness summary">
        <div className="fairness-kpi">
          <div className="fairness-kpi-top">
            <span className="fairness-kpi-label">Coverage &amp; OT</span>
            <strong
              className={`fairness-kpi-value${(cohort === "all" ? summary.totalOvertimeMinutes : benchmarks.overtimeMinutes) > 0 ? " is-danger" : " is-ok"}`}
            >
              {summary.coveragePct}%
            </strong>
          </div>
          <span className="fairness-kpi-sub">
            {summary.filledSlots}/{summary.totalSlots} filled ·{" "}
            {formatHours(
              cohort === "all"
                ? summary.totalOvertimeMinutes
                : benchmarks.overtimeMinutes,
            )}{" "}
            OT
            {benchmarks.quickTurnTotal > 0
              ? ` · ${benchmarks.quickTurnTotal} short rest`
              : ""}
          </span>
          {loadDots.length > 0 && (
            <DistributionStrip
              label="Target load by staff member, 100% is target"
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
              {shownWeekendRange
                ? `${shownWeekendRange.min}–${shownWeekendRange.max}`
                : "—"}
            </strong>
          </div>
          <span className="fairness-kpi-sub">
            {weekendDots.length > 0
              ? `Avg ${benchmarks.avgWeekends.toFixed(1)} weekend shifts across ${weekendDots.length} eligible staff`
              : "No active staff eligible for weekends"}
          </span>
          {weekendDots.length > 0 && (
            <DistributionStrip
              label={`Weekend shifts by staff member, average ${benchmarks.avgWeekends.toFixed(1)}`}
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
              {prefRef !== null ? `${prefRef}%` : "—"}
            </strong>
          </div>
          <span className="fairness-kpi-sub">
            {prefDots.length > 0
              ? `Honored across ${prefDots.length} staff with shift preferences`
              : "No time-of-day preferences configured"}
          </span>
          {prefDots.length > 0 && (
            <DistributionStrip
              label={`Preference match by staff member${prefRef !== null ? `, ${cohort === "all" ? "team" : "group"} ${prefRef}%` : ""}`}
              items={prefDots}
              maxVal={100}
              refVal={prefRef}
              refLabel={`${cohort === "all" ? "Team" : "Group"} ${prefRef ?? 0}% ┆`}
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
              const weekendOutlier = isWeekendOutlier(row, outlierWeekendRange);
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
                  <MetricCell
                    value={row.weekendShifts}
                    shifts={row.shiftCount}
                    max={benchmarks.maxWeekends}
                    avg={benchmarks.avgWeekends}
                    fill={weekendOutlier ? "is-warn" : "is-marker"}
                    outlier={weekendOutlier}
                  />
                  <MetricCell
                    value={row.nightShifts}
                    shifts={row.shiftCount}
                    max={benchmarks.maxNights}
                    avg={benchmarks.avgNights}
                    fill="is-night"
                  />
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
                        className={`tag display tag-${preferenceTone(row.preferenceMatchPct)}`}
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
