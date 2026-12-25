import { useId, useMemo, useState } from "react";
import {
  shortWeekdays,
  sundayFirst,
  weekdayLabels,
  weekdayNames,
} from "../lib/calendar";
import type {
  EmployeeData,
  EmployeeRestriction,
  TimeOfDay,
} from "../lib/employees";
import type { Weekday } from "../lib/ipc";
import type { Feedback } from "../lib/recordFeedback";
import type { Assignment } from "../lib/schedules";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { plural } from "../lib/text";
import { timeOfDayClass, TIMES_OF_DAY, timeOfDayTitle } from "../lib/timeOfDay";
import { MATRIX_BANDS, matrixCell, type Band } from "./restrictionWeek";
import { usualWeek } from "./scheduleStats";

const worksField = {
  day: "can_work_day_shift",
  evening: "can_work_evening_shift",
  night: "can_work_night_shift",
} as const satisfies Record<TimeOfDay, keyof EmployeeData>;

/**
 * Unified interactive week canvas: inspect worked shifts in read-only Worked
 * mode, or switch to Paint blocks mode to toggle recurring weekday cells,
 * whole days, or whole shift bands cleanly aligned to workweekStart.
 */
export function UsualWeek({
  data,
  shifts,
  rules,
  templates,
  workweekStart = "sunday",
  caption,
  busy = false,
  feedback = null,
  onClearFeedback,
  onOpenNeverWorks,
  onToggleCell,
  onToggleDay,
  onToggleBand,
}: {
  data: EmployeeData;
  /** Null while the shifts are not known, so no cell claims there are none. */
  shifts: readonly Assignment[] | null;
  /** Null while the restrictions are not known. */
  rules: readonly EmployeeRestriction[] | null;
  templates: readonly ShiftTemplate[];
  workweekStart?: Weekday;
  /** What the numbers count, e.g. "shifts on each day, Jan 3–30". */
  caption: string;
  busy?: boolean;
  feedback?: Feedback | null;
  onClearFeedback?: (() => void) | undefined;
  onOpenNeverWorks?: (() => void) | undefined;
  onToggleCell?: ((weekday: Weekday, band: Band) => void) | undefined;
  onToggleDay?: ((weekday: Weekday) => void) | undefined;
  onToggleBand?: ((band: Band) => void) | undefined;
}) {
  const titleId = useId();
  const [mode, setMode] = useState<"worked" | "paint">("worked");
  const counts = useMemo(() => (shifts ? usualWeek(shifts) : null), [shifts]);

  const startIdx = sundayFirst.indexOf(workweekStart);
  const orderedIndices = useMemo(
    () => Array.from({ length: 7 }, (_, i) => (startIdx + i) % 7),
    [startIdx],
  );

  const rows = TIMES_OF_DAY.map((time) => {
    const band = MATRIX_BANDS.find((b) => b.id === time)!;
    return {
      time,
      band,
      cells: orderedIndices.map((index) => {
        const weekday = sundayFirst[index]!;
        const weekend = index === 0 || index === 6;
        const blocked = rules
          ? matrixCell(rules, templates, weekday, band)
          : null;
        const profileBlocked =
          !data[worksField[time]] || (weekend && !data.can_work_weekends);
        const why = !data[worksField[time]]
          ? `Does not work ${timeOfDayTitle[time].toLowerCase()}s`
          : weekend && !data.can_work_weekends
            ? "Does not work weekends"
            : blocked?.state === "blocked"
              ? `Blocked: ${blocked.blockedBy || "restriction"}`
              : "";
        const partly =
          !why && blocked?.state === "partly"
            ? `Partly blocked: ${blocked.blockedBy}`
            : "";
        // A condition does not rule the day out, so it is said in words only.
        const only =
          !why && !weekend && !data.can_work_weekdays
            ? "Only when entered as available"
            : "";
        const wideBlock = Boolean(blocked?.own && blocked.wide);
        const canToggle =
          Boolean(onToggleCell) &&
          rules !== null &&
          !profileBlocked &&
          (blocked?.state !== "blocked" || Boolean(blocked.own));
        return {
          weekday,
          name: weekdayNames[index],
          count: counts?.[time][index] ?? null,
          why,
          wideBlock,
          canToggle,
          blockedState: blocked?.state ?? "open",
          notes: [why, partly, only].filter(Boolean),
        };
      }),
    };
  });

  const cells = rows.flatMap((row) => row.cells);
  const anyBlocked = cells.some((cell) => cell.why && !cell.count);
  const anyAgainst = cells.some((cell) => cell.why && cell.count);
  const paintMode = mode === "paint" && Boolean(onToggleCell);
  const openDayCount = orderedIndices.filter((_, colIdx) =>
    rows.some(
      (row) =>
        row.cells[colIdx]!.blockedState !== "blocked" &&
        !row.cells[colIdx]!.why,
    ),
  ).length;
  const openSlotCount = cells.filter(
    (cell) => cell.blockedState === "open" && !cell.why,
  ).length;

  return (
    <section
      className={`person-week${paintMode ? " is-paint-mode" : ""}`}
      aria-labelledby={titleId}
    >
      <div className="person-week-head">
        <h3 id={titleId}>
          A usual week <small>{caption}</small>
        </h3>
        <div className="cluster" style={{ gap: 8 }}>
          {paintMode && rules !== null && (
            <span className="tag display">
              {openDayCount}/7 days · {openSlotCount}/21 slots open
            </span>
          )}
          {onToggleCell && (
            <div
              className="segmented person-week-mode"
              role="group"
              aria-label="Usual week mode"
            >
              <button
                type="button"
                aria-pressed={!paintMode}
                onClick={() => setMode("worked")}
              >
                Worked
              </button>
              <button
                type="button"
                aria-pressed={paintMode}
                onClick={() => setMode("paint")}
              >
                Paint blocks
              </button>
            </div>
          )}
        </div>
      </div>
      <table aria-labelledby={titleId}>
        <thead>
          <tr>
            <td />
            {orderedIndices.map((index) => {
              const weekday = sundayFirst[index]!;
              return (
                <th key={weekday} scope="col">
                  {paintMode && onToggleDay && rules !== null ? (
                    <button
                      type="button"
                      className="person-week-hdr-btn"
                      disabled={busy}
                      title={`Block or allow all of ${weekdayLabels[weekday]}`}
                      onClick={() => onToggleDay(weekday)}
                    >
                      {shortWeekdays[index]}
                    </button>
                  ) : (
                    shortWeekdays[index]
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ time, band, cells: rowCells }) => (
            <tr key={time}>
              <th scope="row">
                {paintMode && onToggleBand && rules !== null ? (
                  <button
                    type="button"
                    className="person-week-hdr-btn is-band"
                    disabled={busy}
                    title={`Block or allow all ${band.label} shifts`}
                    onClick={() => onToggleBand(band)}
                  >
                    {timeOfDayTitle[time]}
                  </button>
                ) : (
                  timeOfDayTitle[time]
                )}
              </th>
              {rowCells.map(
                ({
                  weekday,
                  name,
                  count,
                  why,
                  wideBlock,
                  canToggle,
                  blockedState,
                  notes,
                }) => {
                  const words = [
                    ...(count === null
                      ? []
                      : [count ? plural(count, "shift") : "No shifts"]),
                    ...notes,
                  ].join(". ");
                  const showWorked = !paintMode && Boolean(count);
                  const cls = showWorked
                    ? `person-cell is-worked ${timeOfDayClass[time]}${why ? " is-against" : ""}`
                    : `person-cell${why ? " is-never hatch-off" : ""}${paintMode && !why ? " is-open-paint" : ""}`;
                  const actionHint = wideBlock
                    ? "Covered by a broader rule (edit under Never works)."
                    : blockedState === "blocked"
                      ? "Click to allow."
                      : "Click to block.";
                  const label = `${name} ${timeOfDayTitle[time].toLowerCase()}: ${words || "loading"}`;
                  return (
                    <td key={weekday}>
                      {paintMode && canToggle ? (
                        <button
                          type="button"
                          className={`${cls} is-interactive`}
                          disabled={busy}
                          aria-pressed={blockedState === "blocked"}
                          title={`${label}. ${actionHint}`}
                          onClick={() => onToggleCell?.(weekday, band)}
                        >
                          {blockedState === "blocked" ? (
                            <span
                              className="person-cell-mark"
                              aria-hidden="true"
                            >
                              {wideBlock ? "■" : "✕"}
                            </span>
                          ) : (
                            <span
                              className="person-cell-open"
                              aria-hidden="true"
                            >
                              {count ? `${count}·✓` : "Open"}
                            </span>
                          )}
                          <span className="visually-hidden">{label}</span>
                        </button>
                      ) : (
                        <span className={cls} title={label}>
                          {showWorked ? (
                            <b aria-hidden="true">{count}</b>
                          ) : null}
                          <span className="visually-hidden">{words}</span>
                        </span>
                      )}
                    </td>
                  );
                },
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {feedback && (
        <div
          className={`person-week-feedback notice ${feedback.failed ? "notice-error" : "notice-info"}`}
          role="status"
        >
          <span>{feedback.message}</span>
          <div className="cluster" style={{ gap: 6 }}>
            {onOpenNeverWorks && feedback.message.includes("Never works") && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={onOpenNeverWorks}
              >
                Open Never works
              </button>
            )}
            {onClearFeedback && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={onClearFeedback}
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}
      {(anyBlocked || anyAgainst || paintMode) && (
        <p className="person-legend">
          {paintMode && (
            <span>
              Click any cell, day, or shift row to toggle a recurring block
            </span>
          )}
          {anyBlocked && (
            <span>
              <i className="hatch-off" aria-hidden="true" />
              Does not work these
            </span>
          )}
          {anyAgainst && (
            <span>
              <i className="is-against" aria-hidden="true" />
              Worked, although this page says they do not
            </span>
          )}
        </p>
      )}
    </section>
  );
}
