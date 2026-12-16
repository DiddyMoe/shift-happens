import { useMemo, useState } from "react";
import { shortMonths, shortWeekdays } from "../lib/calendar";
import {
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionLabel,
  positionWithSlot,
  shortPositionCode,
} from "../lib/board";
import { displayLocalDate } from "../lib/localDate";
import { magnetStyle } from "../lib/magnetColor";
import type { Assignment } from "../lib/schedules";
import type { StaffWindowMetrics } from "../lib/schedulingPolicy";
import type { AssignmentIssue } from "../lib/validation";
import type { DayCoverage } from "./boardCoverage";
import { BoardRowHeader } from "./BoardGrid";
import type { BoardDay } from "./useBoardNavigation";
import type { BoardView } from "./useBoardPreferences";
import type { useBoardRows } from "./useBoardRows";

interface GhostEntry {
  readonly kind: "pto-approved" | "pto-requested" | "unavailable" | "available";
  readonly label: string;
  readonly title: string;
}

/**
 * Semantic Zoom Pattern Overview for 4W and 6W horizons:
 * 1) Top coverage heatmap strip (4 or 6 week cards; click a week title to zoom
 *    straight into 1W, click any day tile to inspect in the Day Loupe).
 * 2) Clean pattern rhythm rows (role-colored shift blocks + hatched PTO spans,
 *    no illegible micro-text).
 * 3) Interactive Day Loupe panel listing every shift on the focused day with
 *    one-click inspection and zoom-to-1W.
 */
export function MultiWeekOverview({
  days,
  rows,
  view,
  dailyCoverage,
  issueDetails,
  openInWindow,
  staffMetrics,
  ghostMap,
  showOverlay,
  disabled,
  inspectorOpen = false,
  otThresholdMinutes = 2400,
  maxConsecutiveLimit = 5,
  onSelectShift,
  onZoomToWeek,
}: {
  days: readonly BoardDay[];
  rows: ReturnType<typeof useBoardRows>["rows"];
  view: BoardView;
  dailyCoverage: ReadonlyMap<string, DayCoverage>;
  issueDetails: ReadonlyMap<string, AssignmentIssue> | undefined;
  openInWindow: number;
  staffMetrics: ReadonlyMap<string, StaffWindowMetrics> | null;
  ghostMap: ReadonlyMap<string, GhostEntry>;
  showOverlay: boolean;
  disabled: boolean;
  inspectorOpen?: boolean | undefined;
  otThresholdMinutes?: number | undefined;
  maxConsecutiveLimit?: number | undefined;
  onSelectShift: ((assignment: Assignment) => void) | undefined;
  onZoomToWeek: (date: string) => void;
}) {
  const firstInRange = days.find((d) => d.inRange)?.date ?? days[0]?.date ?? "";
  const [selectedDay, setSelectedDay] = useState(firstInRange);
  const activeDay = days.some((d) => d.date === selectedDay && d.inRange)
    ? selectedDay
    : firstInRange;

  const weeks = useMemo(() => {
    const groups: { index: number; label: string; days: BoardDay[] }[] = [];
    for (let i = 0; i < days.length; i += 7) {
      const slice = days.slice(i, i + 7);
      if (!slice.length) continue;
      const a = slice[0]!;
      const b = slice.at(-1)!;
      const mA = shortMonths[Number(a.date.slice(5, 7)) - 1] ?? "";
      const mB = shortMonths[Number(b.date.slice(5, 7)) - 1] ?? "";
      const dA = Number(a.date.slice(8));
      const dB = Number(b.date.slice(8));
      const span = mA === mB ? `${mA} ${dA}–${dB}` : `${mA} ${dA}–${mB} ${dB}`;
      groups.push({
        index: Math.floor(i / 7) + 1,
        label: `Wk ${Math.floor(i / 7) + 1} · ${span}`,
        days: slice,
      });
    }
    return groups;
  }, [days]);

  const loupeShifts = useMemo(() => {
    if (!activeDay) return [];
    const list: Assignment[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      for (const a of row.byDate.get(activeDay) ?? []) {
        if (seen.has(a.id)) continue;
        seen.add(a.id);
        list.push(a);
      }
    }
    return list.sort((a, b) => {
      const aErr = issueDetails?.get(a.id)?.severity === "error" ? 0 : 1;
      const bErr = issueDetails?.get(b.id)?.severity === "error" ? 0 : 1;
      if (aErr !== bErr) return aErr - bErr;
      const aOpen = isOpen(a) ? 0 : 1;
      const bOpen = isOpen(b) ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      return a.actual_start_datetime.localeCompare(b.actual_start_datetime);
    });
  }, [activeDay, rows, issueDetails]);

  const activeCov = activeDay ? dailyCoverage.get(activeDay) : undefined;
  const activeDayObj = days.find((d) => d.date === activeDay);

  return (
    <div className="mw-overview">
      <div className="mw-heatmap" role="region" aria-label="Coverage heatmap">
        {weeks.map((week) => {
          const firstValid = week.days.find((d) => d.inRange)?.date;
          let weekErrors = 0;
          let weekOpen = 0;
          for (const d of week.days) {
            const cov = dailyCoverage.get(d.date);
            if (!cov || !d.inRange) continue;
            weekErrors += cov.errors;
            weekOpen += cov.open;
          }
          const badgeTone =
            weekErrors > 0
              ? "tag-danger"
              : weekOpen > 0
                ? "tag-warn"
                : "tag-ok";
          const badgeText =
            weekErrors > 0
              ? `${weekErrors} blocker${weekErrors === 1 ? "" : "s"}`
              : weekOpen > 0
                ? `${weekOpen} open`
                : "Covered";
          return (
            <div key={week.index} className="mw-week-card">
              <div className="mw-week-head">
                <button
                  type="button"
                  className="mw-week-zoom"
                  disabled={!firstValid}
                  title="Zoom into 1-week detail view"
                  onClick={() => firstValid && onZoomToWeek(firstValid)}
                >
                  {week.label} ↗
                </button>
                {firstValid && (
                  <span className={`tag ${badgeTone}`}>{badgeText}</span>
                )}
              </div>
              <div className="mw-week-days">
                {week.days.map((d) => {
                  const cov = dailyCoverage.get(d.date);
                  const tone =
                    !d.inRange || !cov || cov.total === 0
                      ? "outside"
                      : cov.errors > 0
                        ? "error"
                        : cov.open > 0
                          ? "gap"
                          : cov.warnings > 0
                            ? "warning"
                            : "ok";
                  const label = cov
                    ? `${shortWeekdays[d.weekday]} ${d.date} · ${cov.filled}/${cov.total} filled`
                    : d.date;
                  return (
                    <button
                      key={d.date}
                      type="button"
                      className={`mw-day-tile is-${tone}`}
                      disabled={!d.inRange}
                      aria-pressed={d.date === activeDay}
                      title={label}
                      aria-label={label}
                      onClick={() => setSelectedDay(d.date)}
                    >
                      {Number(d.date.slice(8))}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className={`mw-body${inspectorOpen ? " is-inspector-open" : ""}`}>
        <div
          className="mw-rhythm-wrap"
          role="region"
          aria-label="Multi-week pattern rhythm"
        >
          <table
            className="mw-rhythm-table"
            style={{
              minWidth: `${164 + days.length * 26}px`,
            }}
          >
            <colgroup>
              <col className="mw-row-col" />
              {days.map((d) => (
                <col key={d.date} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="board-corner">
                  {view === "employees" ? "Staff & hours" : "Position"}
                </th>
                {days.map((d) => (
                  <th
                    key={d.date}
                    scope="col"
                    className={[
                      d.startsWeek ? "is-week-start" : "",
                      d.date === activeDay ? "is-selected-col" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <button
                      type="button"
                      className="btn-quiet"
                      style={{
                        padding: 0,
                        width: "100%",
                        fontSize: 11,
                        fontWeight: d.date === activeDay ? 700 : 500,
                      }}
                      disabled={!d.inRange}
                      onClick={() => setSelectedDay(d.date)}
                      title={`${shortWeekdays[d.weekday]} ${d.date}`}
                    >
                      {Number(d.date.slice(8))}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className={row.open ? "is-open-row" : ""}>
                  <BoardRowHeader
                    row={row}
                    view={view}
                    openInWindow={openInWindow}
                    affected={false}
                    staffMetrics={staffMetrics}
                    projected={null}
                    otThresholdMinutes={otThresholdMinutes}
                    maxConsecutiveLimit={maxConsecutiveLimit}
                  />
                  {days.map((d) => {
                    const items = row.byDate.get(d.date) ?? [];
                    const ghost =
                      showOverlay &&
                      d.inRange &&
                      view === "employees" &&
                      !row.open &&
                      !row.allByDate.has(d.date)
                        ? ghostMap.get(`${row.key}|${d.date}`)
                        : undefined;
                    const primary = items[0];
                    const hasError = items.some(
                      (a) => issueDetails?.get(a.id)?.severity === "error",
                    );
                    const isOpenCell = primary ? isOpen(primary) : false;
                    const blockTitle = primary
                      ? `${positionLabel(primary)} · ${isOpenCell ? "Open" : employeeLabel(primary)} · ${d.date}`
                      : "";
                    return (
                      <td
                        key={d.date}
                        className={[
                          d.startsWeek ? "is-week-start" : "",
                          d.date === activeDay ? "is-selected-col" : "",
                          !d.inRange
                            ? "is-outside"
                            : d.weekday === 0 || d.weekday === 6
                              ? "is-weekend"
                              : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                      >
                        {primary ? (
                          <button
                            type="button"
                            className={`mw-block${hasError ? " is-error" : isOpenCell ? " is-open" : ""}`}
                            style={
                              hasError || isOpenCell
                                ? undefined
                                : magnetStyle(primary.shift_color_snapshot)
                            }
                            disabled={disabled}
                            title={blockTitle}
                            aria-label={[
                              blockTitle,
                              items.length > 1 ? `${items.length} shifts` : "",
                              hasError ? "has a problem" : "",
                            ]
                              .filter(Boolean)
                              .join(", ")}
                            onClick={() => {
                              setSelectedDay(d.date);
                              onSelectShift?.(primary);
                            }}
                          >
                            {hasError
                              ? "!"
                              : isOpenCell
                                ? "+"
                                : items.length > 1
                                  ? `${items.length}`
                                  : shortPositionCode(primary).slice(0, 2)}
                          </button>
                        ) : ghost &&
                          (ghost.kind === "pto-approved" ||
                            ghost.kind === "pto-requested") ? (
                          <button
                            type="button"
                            className="mw-block is-pto"
                            title={ghost.title}
                            aria-label={`${ghost.title}, ${row.label}, ${d.date}`}
                            onClick={() => setSelectedDay(d.date)}
                          >
                            P
                          </button>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!inspectorOpen && (
          <aside className="mw-loupe" aria-label="Selected day details">
            <div className="mw-loupe-head">
              <div>
                <h3 style={{ margin: 0 }}>
                  {activeDayObj
                    ? `${shortWeekdays[activeDayObj.weekday]}, `
                    : ""}
                  {activeDay ? displayLocalDate(activeDay) : "Day Loupe"}
                </h3>
                {activeCov && (
                  <p className="field-help" style={{ margin: "2px 0 0" }}>
                    {activeCov.filled}/{activeCov.total} filled
                    {activeCov.open > 0 ? ` · ${activeCov.open} open` : ""}
                    {activeCov.errors > 0
                      ? ` · ${activeCov.errors} blocker${activeCov.errors === 1 ? "" : "s"}`
                      : ""}
                  </p>
                )}
              </div>
              {activeDay && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onZoomToWeek(activeDay)}
                >
                  Open 1W →
                </button>
              )}
            </div>
            {loupeShifts.length === 0 ? (
              <p className="muted" style={{ fontSize: 13 }}>
                No shifts match the current filter on this day.
              </p>
            ) : (
              <ul className="mw-loupe-list">
                {loupeShifts.map((shift) => {
                  const open = isOpen(shift);
                  const issue = issueDetails?.get(shift.id);
                  const err = issue?.severity === "error";
                  return (
                    <li key={shift.id}>
                      <button
                        type="button"
                        className={`mw-loupe-item${err ? " is-error" : open ? " is-open" : ""}`}
                        disabled={disabled || !onSelectShift}
                        onClick={() => onSelectShift?.(shift)}
                      >
                        <span style={{ minWidth: 0 }}>
                          <strong style={{ display: "block" }}>
                            {positionWithSlot(shift)} ·{" "}
                            {open ? "Open shift" : employeeLabel(shift)}
                          </strong>
                          <span className="field-help" style={{ margin: 0 }}>
                            {boardShiftClock(shift)}
                            {err && issue.labels[0]
                              ? ` · ${issue.labels[0]}`
                              : ""}
                          </span>
                        </span>
                        {err ? (
                          <span className="tag tag-danger">!</span>
                        ) : open ? (
                          <span className="tag tag-warn">Fill</span>
                        ) : issue ? (
                          <span className="tag tag-warn">▲</span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
