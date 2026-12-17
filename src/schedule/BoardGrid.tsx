import { useMemo } from "react";
import { Popover } from "../Popover";
import { shortWeekdays, shortMonths } from "../lib/calendar";
import { boardShiftClock, isOpen, weekSpanLabel } from "../lib/board";
import { formatHours } from "../lib/duration";
import { employmentShortLabels } from "../lib/employees";
import { magnetStyle } from "../lib/magnetColor";
import type { Assignment } from "../lib/schedules";
import type { StaffWindowMetrics } from "../lib/schedulingPolicy";
import type { DayCoverage } from "./boardCoverage";
import type { BoardDay } from "./useBoardNavigation";
import type { BoardView, BoardHorizon } from "./useBoardPreferences";
import type { useBoardRows } from "./useBoardRows";

interface CoverageProps {
  days: readonly BoardDay[];
  dailyCoverage: ReadonlyMap<string, DayCoverage>;
  coverageNotice: string | undefined;
}

export function BoardHeader({
  days,
  horizon,
  view,
  today,
  previewDate,
  hoverDate,
  dailyCoverage,
  onZoomToWeek,
  theadRef,
}: CoverageProps & {
  horizon: BoardHorizon;
  view: BoardView;
  today: string;
  previewDate: string | undefined;
  hoverDate?: string | undefined;
  onZoomToWeek?: ((date: string) => void) | undefined;
  theadRef?: React.RefObject<HTMLTableSectionElement | null> | undefined;
}) {
  const showWeekBands = horizon === "4w" || horizon === "6w";
  const weekBands = useMemo(() => {
    if (!showWeekBands) return [];
    const bands: {
      key: string;
      label: string;
      span: number;
      zoomDate: string | undefined;
      even: boolean;
    }[] = [];
    for (let i = 0; i < days.length; i += 7) {
      const slice = days.slice(i, i + 7);
      if (!slice.length) continue;
      const a = slice[0]!;
      const wk = Math.floor(i / 7) + 1;
      bands.push({
        key: a.date,
        label: `Wk ${wk} · ${weekSpanLabel(a.date, slice.at(-1)!.date)}`,
        span: slice.length,
        zoomDate: slice.find((d) => d.inRange)?.date,
        even: wk % 2 === 0,
      });
    }
    return bands;
  }, [days, showWeekBands]);

  return (
    <thead ref={theadRef}>
      {showWeekBands && (
        <tr className="board-week-bands">
          <th scope="col" className="board-corner" aria-label="Weeks">
            {horizon === "6w" ? "6 weeks" : "4 weeks"}
          </th>
          {weekBands.map((band, bi) => (
            <th
              key={band.key}
              colSpan={band.span}
              className={[
                bi > 0 ? "is-week-start" : "",
                band.even ? "is-week-even" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              {onZoomToWeek && band.zoomDate ? (
                <button
                  type="button"
                  className="board-week-band-btn"
                  title={`Zoom into 1W view for ${band.label}`}
                  onClick={() => onZoomToWeek(band.zoomDate!)}
                >
                  <span>{band.label}</span>
                  <span aria-hidden="true">↗</span>
                </button>
              ) : (
                <span className="board-week-band-btn">{band.label}</span>
              )}
            </th>
          ))}
        </tr>
      )}
      <tr className="board-day-row">
        <th scope="col" className="board-corner">
          {view === "employees" ? (
            <span className="board-corner-load">
              <span>Staff · Load</span>
              <span
                className="board-corner-tick"
                title="Vertical reference tick marks the weekly overtime threshold"
              >
                | OT
              </span>
            </span>
          ) : (
            "Position"
          )}
        </th>
        {days.map((d, idx) => {
          const isWeekStart = d.startsWeek;
          const weekNum = Math.floor(idx / 7) + 1;
          const coverage = dailyCoverage.get(d.date);
          const holiday = coverage?.holiday;
          const showMonth =
            idx === 0 || d.date.slice(0, 7) !== days[idx - 1]?.date.slice(0, 7);
          const monthLabel = shortMonths[Number(d.date.slice(5, 7)) - 1] ?? "";
          const headerTitle = [
            `${shortWeekdays[d.weekday]} ${d.date}`,
            holiday,
            coverage?.periodSummary,
            coverage?.shortfallHint,
          ]
            .filter(Boolean)
            .join(" · ");
          const activePeriods =
            !showWeekBands && coverage && coverage.total > 0
              ? (["day", "evening", "night"] as const)
                  .map((key) => ({ key, p: coverage.periods[key] }))
                  .filter(({ p }) => p.total > 0)
              : [];
          return (
            <th
              key={d.date}
              scope="col"
              className={[
                d.weekday === 0 || d.weekday === 6 ? "is-weekend" : "",
                weekNum % 2 === 0 && showWeekBands ? "is-week-even" : "",
                d.date === previewDate ? "is-focused-col" : "",
                d.date === hoverDate ? "is-hover-col" : "",
                d.date === today ? "is-today" : "",
                isWeekStart ? "is-week-start" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              title={headerTitle}
              aria-label={`${shortWeekdays[d.weekday]} ${d.date}${d.date === today ? ", today" : ""}${holiday ? `, ${holiday}` : ""}${coverage?.periodSummary ? `, ${coverage.periodSummary}` : ""}`}
            >
              <span className="board-day-eyebrow">
                {showMonth ? (
                  <span className="board-month-pill">{monthLabel}</span>
                ) : null}
                {isWeekStart ? (
                  <span className="board-week-tag">Wk {weekNum}</span>
                ) : null}
              </span>
              <span className="board-day">
                <span className="board-day-name">
                  {horizon === "4w" || horizon === "6w"
                    ? shortWeekdays[d.weekday]?.[0]
                    : shortWeekdays[d.weekday]}
                </span>
                <span className="board-day-num">{d.date.slice(8)}</span>
              </span>
              {holiday && <span className="board-day-note">{holiday}</span>}
              {activePeriods.length > 0 && (
                <span className="eid-period-bars" aria-hidden="true">
                  {activePeriods.map(({ key, p }) => {
                    const tone =
                      p.errors > 0
                        ? "is-error"
                        : p.open > 0
                          ? "is-warn"
                          : "is-ok";
                    return (
                      <span
                        key={key}
                        className={`eid-period-seg ${tone}`}
                        title={`${key}: ${p.filled}/${p.total}`}
                      />
                    );
                  })}
                </span>
              )}
              {horizon === "1w" && coverage?.shortfallHint && (
                <span
                  className={`eid-shortfall-hint${coverage.errors > 0 ? " is-error" : ""}`}
                >
                  {coverage.shortfallHint}
                </span>
              )}
            </th>
          );
        })}
      </tr>
    </thead>
  );
}

export function BoardFooter({
  days,
  dailyCoverage,
  coverageNotice,
  disabled,
  onSelect,
  cancelSwap,
}: CoverageProps & {
  disabled: boolean;
  onSelect: ((assignment: Assignment) => void) | undefined;
  cancelSwap: () => void;
}) {
  return (
    <tfoot>
      <tr>
        <th scope="row">Daily coverage</th>
        {days.map((d) => {
          const isWeekStart = d.startsWeek;
          const cov = dailyCoverage.get(d.date);
          if (!d.inRange || !cov || cov.total === 0) {
            return (
              <td
                key={d.date}
                className={`muted${isWeekStart ? " is-week-start" : ""}`}
              >
                —
              </td>
            );
          }
          const jump = cov.firstError ?? cov.firstOpen ?? cov.firstWarning;
          const state = cov.errors
            ? "error"
            : cov.open
              ? "gap"
              : cov.warnings
                ? "warning"
                : coverageNotice
                  ? "pending"
                  : "ok";
          const symbol = {
            error: "!",
            gap: "+",
            warning: "▲",
            pending: "…",
            ok: "✓",
          }[state];
          const summary = [
            d.date,
            cov.filled + "/" + cov.total + " filled",
            cov.errors + " blocking",
            cov.open + " open",
            cov.warnings + (cov.warnings === 1 ? " warning" : " warnings"),
            coverageNotice,
            jump &&
              (cov.errors
                ? "Review first blocker"
                : cov.open
                  ? "Review first opening"
                  : "Review first warning"),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <td
              key={d.date}
              className={isWeekStart ? "is-week-start" : undefined}
            >
              <button
                type="button"
                className={`cov-foot-btn is-${state}`}
                data-board-key={"coverage-" + d.date}
                tabIndex={-1}
                disabled={!jump || !onSelect || disabled}
                title={summary}
                aria-label={summary}
                onClick={() => {
                  cancelSwap();
                  if (jump) onSelect?.(jump);
                }}
              >
                <span className="cov-foot-row">
                  <span aria-hidden="true">{symbol}</span>
                  <span>
                    {cov.filled}/{cov.total}
                  </span>
                </span>
                <span className="cov-foot-bar" aria-hidden="true">
                  <span
                    className="cov-foot-fill"
                    style={{
                      width: `${Math.min(100, Math.round((cov.filled / Math.max(1, cov.total)) * 100))}%`,
                    }}
                  />
                </span>
              </button>
            </td>
          );
        })}
      </tr>
    </tfoot>
  );
}

// A former employee may have historical shifts only on another page.
const noHours: StaffWindowMetrics = {
  visiblePaidMinutes: 0,
  visibleShiftCount: 0,
  targetMinutes: null,
  overtimeMinutes: 0,
  underMinimum: false,
  maxConsecutiveDays: 0,
  maxNightStreak: 0,
  quickTurnaroundCount: 0,
  shortestQuickTurnaroundMinutes: null,
  employmentType: null,
};

/**
 * Stephen Few Bullet Graph for staff weekly/window hours:
 * Replaces circular SVG rings with an aligned horizontal bar along a shared
 * 0 → 1.2×OT scale so managers can scan shortfalls, target fit, overtime, and
 * hover-preview deltas vertically down the roster in <0.5s.
 */
function StaffBulletBar({
  baseMinutes,
  projectedMinutes,
  targetMinutes,
  otThresholdMinutes,
  overtimeMinutes,
  underMinimum,
  affected,
}: {
  baseMinutes: number;
  projectedMinutes: number;
  targetMinutes: number | null;
  otThresholdMinutes: number;
  overtimeMinutes: number;
  underMinimum: boolean;
  affected: boolean;
}) {
  const maxScale = Math.max(60, Math.round(otThresholdMinutes * 1.2));
  const otTickPct = Math.min(96, (otThresholdMinutes / maxScale) * 100);
  const targetPct =
    targetMinutes && targetMinutes > 0
      ? Math.min(100, (targetMinutes / maxScale) * 100)
      : null;
  const shownBase = affected
    ? Math.min(baseMinutes, projectedMinutes)
    : projectedMinutes;
  const basePct = Math.min(100, (shownBase / maxScale) * 100);
  const deltaMinutes = affected ? Math.abs(projectedMinutes - baseMinutes) : 0;
  const deltaPct = Math.min(100 - basePct, (deltaMinutes / maxScale) * 100);
  const tone =
    overtimeMinutes > 0
      ? "is-danger"
      : underMinimum
        ? "is-warn"
        : targetMinutes && projectedMinutes >= targetMinutes
          ? "is-ok"
          : "is-marker";
  const deltaTone =
    projectedMinutes < baseMinutes
      ? "is-removing"
      : overtimeMinutes > 0
        ? "is-danger"
        : "is-adding";
  return (
    <div className="staff-bullet-track" aria-hidden="true">
      {targetPct !== null && (
        <span
          className="staff-bullet-target-band"
          style={{ width: `${targetPct}%` }}
        />
      )}
      <span
        className={`staff-bullet-fill ${tone}`}
        style={{ width: `${basePct}%` }}
      />
      {deltaPct > 0 && (
        <span
          className={`staff-bullet-delta ${deltaTone}`}
          style={{ left: `${basePct}%`, width: `${deltaPct}%` }}
        />
      )}
      <span className="staff-bullet-tick" style={{ left: `${otTickPct}%` }} />
    </div>
  );
}

export function BoardRowHeader({
  row,
  view,
  openInWindow,
  openRowCollapsed = false,
  onToggleOpenRow,
  affected,
  staffMetrics,
  projected,
  otThresholdMinutes = 2400,
  maxConsecutiveLimit = 5,
  onRowContextMenu,
}: {
  row: ReturnType<typeof useBoardRows>["rows"][number];
  view: BoardView;
  openInWindow: number;
  openRowCollapsed?: boolean | undefined;
  onToggleOpenRow?: (() => void) | undefined;
  affected: boolean;
  staffMetrics: ReadonlyMap<string, StaffWindowMetrics> | null;
  projected: ReadonlyMap<string, StaffWindowMetrics> | null;
  otThresholdMinutes?: number | undefined;
  maxConsecutiveLimit?: number | undefined;
  onRowContextMenu?:
    | ((
        e: React.MouseEvent<HTMLElement>,
        rowKey: string,
        label: string,
      ) => void)
    | undefined;
}) {
  const copyNames = row.copyNames && [...row.copyNames].join(" / ");
  const original =
    view === "employees" && !row.open
      ? (staffMetrics?.get(row.key) ?? noHours)
      : undefined;
  const metrics =
    affected && original ? (projected?.get(row.key) ?? noHours) : original;
  const hasQuickTurn = (metrics?.quickTurnaroundCount ?? 0) > 0;
  const highStreak =
    (metrics?.maxConsecutiveDays ?? 0) >= Math.max(4, maxConsecutiveLimit);
  const highNights = (metrics?.maxNightStreak ?? 0) >= 3;
  const strainBadge =
    metrics && (hasQuickTurn || highStreak || highNights)
      ? hasQuickTurn
        ? {
            tone: "is-danger",
            text: `${metrics.shortestQuickTurnaroundMinutes !== null ? formatHours(metrics.shortestQuickTurnaroundMinutes) : "Short"} rest`,
            title: `${metrics.quickTurnaroundCount} quick turnaround${metrics.quickTurnaroundCount === 1 ? "" : "s"} in view${highStreak ? ` · ${metrics.maxConsecutiveDays} consecutive days` : ""}`,
          }
        : highNights
          ? {
              tone: "is-warn",
              text: `${metrics.maxNightStreak}N`,
              title: `${metrics.maxNightStreak} consecutive night shifts in view`,
            }
          : {
              tone: "is-warn",
              text: `${metrics.maxConsecutiveDays}d`,
              title: `${metrics.maxConsecutiveDays} consecutive working days in view`,
            }
      : null;

  return (
    <th
      scope="row"
      onContextMenu={
        onRowContextMenu && view === "employees" && !row.open
          ? (e) => onRowContextMenu(e, row.key, row.label)
          : undefined
      }
    >
      <div className="staff-row-head">
        <div className="staff-label">
          <div className="staff-row-top">
            <span className="staff-row-name" title={row.label}>
              {row.label}
            </span>
            {metrics && (
              <span
                className={`staff-hours-inline${metrics.overtimeMinutes > 0 ? " is-danger" : affected ? " is-highlight" : ""}`}
                title="Paid hours in view"
              >
                {affected && original
                  ? `${formatHours(original.visiblePaidMinutes)}→${formatHours(metrics.visiblePaidMinutes)}`
                  : formatHours(metrics.visiblePaidMinutes)}
              </span>
            )}
            {onRowContextMenu && view === "employees" && !row.open && (
              <button
                type="button"
                className="board-row-ctx-trigger"
                aria-label={`Actions for ${row.label}`}
                aria-haspopup="menu"
                title={`Actions for ${row.label} (or right-click)`}
                onClick={(e) => onRowContextMenu(e, row.key, row.label)}
              >
                ⋮
              </button>
            )}
          </div>
          {copyNames && (
            <span className="board-row-meta" title={copyNames}>
              Staff copy · {copyNames}
            </span>
          )}
          {row.open ? (
            <div className="open-row-head-controls">
              <span className="board-row-meta">
                {openInWindow} open in view
              </span>
              {onToggleOpenRow && (
                <button
                  type="button"
                  className="open-row-toggle-btn"
                  aria-expanded={!openRowCollapsed}
                  title={
                    openRowCollapsed
                      ? "Expand pinned open shifts row"
                      : "Collapse pinned open shifts row to save space"
                  }
                  onClick={onToggleOpenRow}
                >
                  {openRowCollapsed ? "Expand ▸" : "Collapse ▾"}
                </button>
              )}
            </div>
          ) : metrics ? (
            <>
              <StaffBulletBar
                baseMinutes={original?.visiblePaidMinutes ?? 0}
                projectedMinutes={metrics.visiblePaidMinutes}
                targetMinutes={metrics.targetMinutes}
                otThresholdMinutes={otThresholdMinutes}
                overtimeMinutes={metrics.overtimeMinutes}
                underMinimum={metrics.underMinimum}
                affected={affected}
              />
              <div className="staff-hours-row">
                <span
                  className="staff-sub-meta"
                  title="Employment type and minimum target for complete periods in view"
                >
                  {metrics.employmentType
                    ? employmentShortLabels[metrics.employmentType]
                    : "Staff"}
                  {metrics.targetMinutes !== null
                    ? ` · ${formatHours(metrics.targetMinutes)}`
                    : ""}
                </span>
                <span className="staff-badges-inline">
                  {strainBadge && (
                    <span
                      className={`staff-strain-badge ${strainBadge.tone}`}
                      title={strainBadge.title}
                    >
                      {strainBadge.text}
                    </span>
                  )}
                  {metrics.overtimeMinutes > 0 ? (
                    <span
                      className="staff-ot-badge"
                      title={`${formatHours(metrics.overtimeMinutes)} overtime across workweeks touching this view`}
                    >
                      +{formatHours(metrics.overtimeMinutes)} OT
                    </span>
                  ) : metrics.underMinimum ? (
                    <span
                      className="staff-under-badge"
                      title="Below minimum target in a complete period"
                    >
                      Low
                    </span>
                  ) : null}
                </span>
              </div>
            </>
          ) : (
            <span className="board-row-meta">
              {row.weekItems.length}{" "}
              {row.weekItems.length === 1 ? "shift" : "shifts"}
            </span>
          )}
        </div>
      </div>
    </th>
  );
}

export function BoardLegend({
  assignments,
  readOnly,
}: {
  assignments: readonly Assignment[];
  readOnly: boolean;
}) {
  const legendChips = useMemo(() => {
    const seen = new Map<
      string,
      { name: string; clock: string; color: string | null }
    >();
    const names = new Set<string>();
    const repeated = new Set<string>();
    for (const a of assignments) {
      if (isOpen(a)) continue;
      const name = a.shift_name_snapshot;
      const color = a.shift_color_snapshot;
      const clock = boardShiftClock(a, true);
      const key = `${name}|${color ?? ""}|${clock}`;
      if (!seen.has(key)) {
        if (names.has(name)) repeated.add(name);
        names.add(name);
        seen.set(key, { name, clock, color });
      }
    }
    return Array.from(seen, ([key, { name, clock, color }]) => (
      <span
        key={key}
        className="board-legend-chip"
        title={`${name} (${clock})`}
      >
        <span
          className="board-legend-swatch"
          style={magnetStyle(color)}
          aria-hidden="true"
        />
        <span>
          {name}
          {repeated.has(name) && ` · ${clock}`}
        </span>
      </span>
    ));
  }, [assignments]);

  return (
    <div
      className="board-legend"
      role="group"
      aria-label="Board legend and shortcuts"
    >
      <div className="board-legend-items">
        {legendChips.slice(0, 6)}
        {legendChips.length > 6 && (
          <Popover
            className="btn-link board-legend-more"
            label={`+${legendChips.length - 6} more`}
            panelClassName="menu board-legend-overflow"
            panelLabel="More shift templates"
          >
            {legendChips.slice(6)}
          </Popover>
        )}
        <span className="board-legend-sep" aria-hidden="true" />
        <span className="board-legend-chip">
          <span className="magnet-issue-badge is-error" aria-hidden="true">
            !
          </span>
          <span>Error</span>
        </span>
        <span className="board-legend-chip">
          <span className="magnet-issue-badge is-warning" aria-hidden="true">
            ▲
          </span>
          <span>Warning</span>
        </span>
        <span className="board-legend-chip">
          <span className="board-legend-open" aria-hidden="true" />
          <span>Open</span>
        </span>
      </div>
      {!readOnly && (
        <div className="board-legend-keys">
          <span>
            <kbd>R</kbd> Reassign
          </span>
          <span>
            <kbd>S</kbd> Swap
          </span>
          <span>
            <kbd>L</kbd> Lock
          </span>
          <span>
            <kbd>O</kbd> Open
          </span>
          <span className="board-legend-drag-hint">· Drag to move or swap</span>
        </div>
      )}
    </div>
  );
}
