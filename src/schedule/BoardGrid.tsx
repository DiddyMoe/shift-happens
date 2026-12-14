import { useMemo } from "react";
import { Popover } from "../Popover";
import { shortWeekdays, shortMonths } from "../lib/calendar";
import { boardShiftClock, initials, isOpen } from "../lib/board";
import { formatHours } from "../lib/duration";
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
  dailyCoverage,
  coverageNotice,
}: CoverageProps & {
  horizon: BoardHorizon;
  view: BoardView;
  today: string;
  previewDate: string | undefined;
}) {
  return (
    <thead>
      <tr>
        <th scope="col" className="board-corner">
          {view === "employees" ? "Staff & hours" : "Position"}
        </th>
        {days.map((d, idx) => {
          const isWeekStart = d.startsWeek;
          const weekNum = Math.floor(idx / 7) + 1;
          const coverage = dailyCoverage.get(d.date);
          const tones = coverage?.slotTones ?? [];
          const holiday = coverage?.holiday;
          const showMonth =
            idx === 0 || d.date.slice(0, 7) !== days[idx - 1]?.date.slice(0, 7);
          const monthLabel = shortMonths[Number(d.date.slice(5, 7)) - 1] ?? "";
          return (
            <th
              key={d.date}
              scope="col"
              className={[
                d.weekday === 0 || d.weekday === 6 ? "is-weekend" : "",
                d.date === previewDate ? "is-focused-col" : "",
                d.date === today ? "is-today" : "",
                isWeekStart ? "is-week-start" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              title={`${shortWeekdays[d.weekday]} ${d.date} ${holiday ?? ""}`}
              aria-label={`${shortWeekdays[d.weekday]} ${d.date}${d.date === today ? ", today" : ""}${holiday ? `, ${holiday}` : ""}`}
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
                  {horizon === "4w"
                    ? shortWeekdays[d.weekday]?.[0]
                    : shortWeekdays[d.weekday]}
                </span>
                <span className="board-day-num">{d.date.slice(8)}</span>
              </span>
              {horizon !== "4w" && (
                <span className="day-coverage-ticks" aria-hidden="true">
                  {tones.map((tone, i) => (
                    <span
                      key={i}
                      className={
                        tone !== "ok"
                          ? `is-${tone}`
                          : coverageNotice
                            ? "is-pending"
                            : ""
                      }
                    />
                  ))}
                </span>
              )}
              {holiday && <span className="board-day-note">{holiday}</span>}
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
                <span aria-hidden="true">{symbol}</span>
                <span>
                  {cov.filled}/{cov.total}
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
};

function StaffHoursRing({
  name,
  pct,
  tone,
}: {
  name: string;
  pct: number;
  tone: string;
}) {
  return (
    <svg
      className="staff-ring"
      width="30"
      height="30"
      viewBox="0 0 30 30"
      aria-hidden="true"
    >
      <circle cx="15" cy="15" r="13" stroke="var(--rule)" />
      <circle
        cx="15"
        cy="15"
        r="13"
        pathLength="100"
        stroke={`var(--${tone})`}
        strokeDasharray={`${pct} 100`}
        transform="rotate(-90 15 15)"
      />
      <text x="15" y="19" textAnchor="middle">
        {initials(name)}
      </text>
    </svg>
  );
}

export function BoardRowHeader({
  row,
  view,
  openInWindow,
  affected,
  staffMetrics,
  projected,
}: {
  row: ReturnType<typeof useBoardRows>["rows"][number];
  view: BoardView;
  openInWindow: number;
  affected: boolean;
  staffMetrics: ReadonlyMap<string, StaffWindowMetrics> | null;
  projected: ReadonlyMap<string, StaffWindowMetrics> | null;
}) {
  const copyNames = row.copyNames && [...row.copyNames].join(" / ");
  const original =
    view === "employees" && !row.open
      ? (staffMetrics?.get(row.key) ?? noHours)
      : undefined;
  const metrics =
    affected && original ? (projected?.get(row.key) ?? noHours) : original;
  const pct =
    metrics?.targetMinutes && metrics.targetMinutes > 0
      ? Math.min(
          100,
          Math.floor(
            (metrics.visiblePaidMinutes / metrics.targetMinutes) * 100,
          ),
        )
      : null;
  return (
    <th scope="row">
      <div className="staff-row-head">
        {metrics && (
          <StaffHoursRing
            name={row.label}
            pct={pct ?? 0}
            tone={
              affected
                ? "highlight"
                : metrics.overtimeMinutes
                  ? "danger"
                  : metrics.underMinimum
                    ? "warn"
                    : pct === 100
                      ? "ok"
                      : "marker"
            }
          />
        )}
        <div className="staff-label">
          <div className="staff-row-top">
            <span className="staff-row-name" title={row.label}>
              {row.label}
            </span>
          </div>
          {copyNames && (
            <span className="board-row-meta" title={copyNames}>
              Staff copy · {copyNames}
            </span>
          )}
          {row.open ? (
            <span className="board-row-meta">{openInWindow} open in view</span>
          ) : metrics ? (
            <>
              <div className="staff-hours-row">
                <span title="Paid hours in view. Minimum targets appear only for whole workweeks or pay periods.">
                  {affected && original && (
                    <span
                      className={metrics.overtimeMinutes ? "delta-ot" : "delta"}
                    >
                      {formatHours(original.visiblePaidMinutes)} →{" "}
                    </span>
                  )}
                  {formatHours(metrics.visiblePaidMinutes)}
                  {!affected && metrics.targetMinutes !== null
                    ? ` / ${formatHours(metrics.targetMinutes)}`
                    : ""}
                </span>
                {metrics.overtimeMinutes > 0 ? (
                  <span
                    className="staff-ot-badge"
                    title={`${formatHours(metrics.overtimeMinutes)} overtime across workweeks touching this view, including scheduled days outside the view`}
                  >
                    OT
                  </span>
                ) : metrics.underMinimum ? (
                  <span
                    className="staff-under-badge"
                    title="Below minimum target in a complete period"
                  >
                    Low
                  </span>
                ) : null}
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
    <div className="board-legend" aria-label="Board legend and shortcuts">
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
          <span aria-hidden="true">☾</span>
          <span>Night</span>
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
