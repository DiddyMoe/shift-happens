import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import { shortWeekdays, sundayFirst, weekdayLabels } from "../lib/calendar";
import { hoursText } from "../lib/duration";
import type { Weekday } from "../lib/ipc";
import type { Position } from "../lib/positionsCoverage";
import { timeOfDayClass } from "../lib/timeOfDay";
import {
  cellKey,
  cellTotal,
  hoursNote,
  mainLine,
  MAX_NEEDED,
  positionCode,
  shiftClock,
  shiftTimeOfDay,
  TYPING_GAP_MS,
  type Cell,
  type NeedLine,
  type ShiftsById,
} from "./weeklyNeeds";

export interface DayTotals {
  readonly day: Weekday;
  /** Why the day can't be shown, such as "No plan", or "". */
  readonly missing: string;
  /** The day's default coverage plan. */
  readonly plan: string;
  readonly shifts: number;
  readonly minutes: number;
}

/** Positions down, days across, one number in each cell, with weekday drag-fill. */
export function NeedsGrid({
  gridRef,
  positions,
  days,
  linesAt,
  savedTotal,
  shifts,
  active,
  onActive,
  onNumber,
  onFillRow,
  onOpen,
  locked,
}: {
  gridRef: RefObject<HTMLTableElement | null>;
  positions: readonly Position[];
  /** The seven days, workweek-start first. */
  days: readonly DayTotals[];
  linesAt: (day: Weekday, positionId: string) => readonly NeedLine[];
  /** The saved number of a changed cell, or null for one as saved. */
  savedTotal: (cell: Cell) => number | null;
  shifts: ShiftsById;
  active: Cell | null;
  onActive: (cell: Cell) => void;
  /**
   * `from` is what the cell held before a number typed in several digits, and
   * `typedAt` when the last of them came.
   */
  onNumber: (
    cell: Cell,
    total: number,
    from: readonly NeedLine[],
    typedAt?: number,
  ) => void;
  onFillRow?: (
    positionId: string,
    fromDay: Weekday,
    targetDays: readonly Weekday[],
  ) => void;
  onOpen: (cell: Cell) => void;
  /** While a save runs, numbers can be read but not changed. */
  locked: boolean;
}) {
  const typed = useRef<{
    key: string;
    text: string;
    at: number;
    from: readonly NeedLine[];
  } | null>(null);
  const [fillDrag, setFillDrag] = useState<{
    positionId: string;
    fromIdx: number;
    toIdx: number;
  } | null>(null);
  const fillDragRef = useRef(fillDrag);
  useEffect(() => {
    fillDragRef.current = fillDrag;
  }, [fillDrag]);

  const isFillDragging = fillDrag !== null;
  useEffect(() => {
    if (!isFillDragging) return;
    const finish = () => {
      const cur = fillDragRef.current;
      setFillDrag(null);
      if (!cur || !onFillRow || cur.fromIdx === cur.toIdx) return;
      const lo = Math.min(cur.fromIdx, cur.toIdx);
      const hi = Math.max(cur.fromIdx, cur.toIdx);
      const fromDay = days[cur.fromIdx]?.day;
      if (!fromDay) return;
      const targets = days
        .slice(lo, hi + 1)
        .filter((d) => !d.missing && d.day !== fromDay)
        .map((d) => d.day);
      if (targets.length > 0) onFillRow(cur.positionId, fromDay, targets);
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [isFillDragging, days, onFillRow]);

  const open = days.filter((day) => !day.missing).map(({ day }) => day);
  const incomplete = days.some((day) => day.missing === "Not loaded");
  // Tab stops at one cell: the last one used, or else the first.
  const stop =
    active && open.includes(active.day)
      ? active
      : positions[0] && open[0]
        ? { positionId: positions[0].id, day: open[0] }
        : null;

  function focusCell(cell: Cell) {
    gridRef.current
      ?.querySelector<HTMLElement>(`[data-cell="${CSS.escape(cellKey(cell))}"]`)
      ?.focus();
  }
  function step(cell: Cell, by: number) {
    typed.current = null;
    const lines = linesAt(cell.day, cell.positionId);
    const total = cellTotal(lines) + by;
    // Shifts added up can pass the limit of one shift, and can still go down.
    if (!locked && total >= 0 && (by < 0 || total <= MAX_NEEDED))
      onNumber(cell, total, lines);
  }
  function move(cell: Cell, down: number, across: number) {
    const row = positions.findIndex((p) => p.id === cell.positionId) + down;
    const column = open.indexOf(cell.day) + across;
    const position =
      positions[Math.min(positions.length - 1, Math.max(0, row))];
    const day = open[Math.min(open.length - 1, Math.max(0, column))];
    if (position && day) focusCell({ positionId: position.id, day });
  }
  function onKeyDown(event: KeyboardEvent, cell: Cell) {
    if (event.altKey || event.metaKey) return;
    const far = event.ctrlKey ? positions.length : 0;
    const width = open.length;
    switch (event.key) {
      case "ArrowUp":
        move(cell, -Math.max(1, far), 0);
        break;
      case "ArrowDown":
        move(cell, Math.max(1, far), 0);
        break;
      case "ArrowLeft":
        move(cell, 0, event.ctrlKey ? -width : -1);
        break;
      case "ArrowRight":
        move(cell, 0, event.ctrlKey ? width : 1);
        break;
      case "Home":
        move(cell, -far, -width);
        break;
      case "End":
        move(cell, far, width);
        break;
      case "F2":
        onOpen(cell);
        break;
      default: {
        if (event.ctrlKey) return;
        const lines = linesAt(cell.day, cell.positionId);
        if (/^\d$/.test(event.key)) {
          const key = cellKey(cell);
          const now = event.timeStamp;
          const last = typed.current;
          const goesOn =
            last?.key === key &&
            now - last.at < TYPING_GAP_MS &&
            Number(last.text + event.key) <= MAX_NEEDED;
          const text = goesOn ? last.text + event.key : event.key;
          const from = goesOn ? last.from : lines;
          typed.current = { key, text, at: now, from };
          if (!locked) onNumber(cell, Number(text), from, now);
        } else if (event.key === "+" || event.key === "=") step(cell, 1);
        else if (event.key === "-" || event.key === "_") step(cell, -1);
        else if (event.key === "Backspace" || event.key === "Delete") {
          typed.current = null;
          if (!locked) onNumber(cell, 0, lines);
        } else return;
      }
    }
    event.preventDefault();
  }

  return (
    <div className="wn-grid-box">
      <div className="wn-grid-scroll">
        <table
          ref={gridRef}
          className="wn-grid"
          role="grid"
          aria-label="People needed in a normal week"
          // A number ends when its cell is left, also for the shift picker.
          onBlur={() => {
            typed.current = null;
          }}
        >
          <colgroup>
            <col className="wn-col-position" />
            {days.map(({ day }) => (
              <col key={day} />
            ))}
            <col className="wn-col-week" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Position</th>
              {days.map(({ day, missing, plan }) => (
                <th
                  key={day}
                  scope="col"
                  className={weekendClass(day)}
                  title={plan || undefined}
                >
                  <span aria-hidden="true">
                    {shortWeekdays[sundayFirst.indexOf(day)]}
                  </span>
                  <span className="visually-hidden">{weekdayLabels[day]}</span>
                  {missing && <small>{missing}</small>}
                </th>
              ))}
              <th scope="col">Week</th>
            </tr>
          </thead>
          <tbody>
            {positions.map((position) => {
              const week = days.reduce(
                (sum, { day }) => sum + cellTotal(linesAt(day, position.id)),
                0,
              );
              const code = positionCode(position);
              return (
                <tr key={position.id}>
                  <th
                    scope="row"
                    className={week || incomplete ? undefined : "is-unused"}
                  >
                    <span className="wn-position">
                      <b
                        title={position.name}
                        className={code.length > 4 ? "is-name" : undefined}
                      >
                        {code}
                        {code !== position.name && (
                          <span className="visually-hidden">
                            , {position.name}
                          </span>
                        )}
                      </b>
                      <small>
                        {incomplete && !week
                          ? ""
                          : hoursNote(
                              (day) => linesAt(day, position.id),
                              shifts,
                              // Word joiners keep a shift's times on one line.
                            ).replaceAll("–", "\u2060–\u2060")}
                      </small>
                    </span>
                  </th>
                  {days.map(({ day, missing }, dayIdx) => {
                    const cell = { day, positionId: position.id };
                    const isActive =
                      active?.day === day && active.positionId === position.id;
                    const inFillPreview =
                      fillDrag !== null &&
                      fillDrag.positionId === position.id &&
                      dayIdx >= Math.min(fillDrag.fromIdx, fillDrag.toIdx) &&
                      dayIdx <= Math.max(fillDrag.fromIdx, fillDrag.toIdx) &&
                      dayIdx !== fillDrag.fromIdx;
                    return (
                      <td
                        key={day}
                        className={weekendClass(day)}
                        onPointerEnter={() => {
                          if (
                            fillDrag &&
                            fillDrag.positionId === position.id &&
                            !missing
                          ) {
                            setFillDrag((cur) =>
                              cur ? { ...cur, toIdx: dayIdx } : cur,
                            );
                          }
                        }}
                      >
                        {missing ? (
                          <span className="wn-missing">–</span>
                        ) : (
                          <NeedCell
                            id={cellKey(cell)}
                            label={`${code}, ${weekdayLabels[day]}`}
                            lines={linesAt(day, position.id)}
                            before={savedTotal(cell)}
                            shifts={shifts}
                            isActive={isActive}
                            isFillPreview={inFillPreview}
                            isStop={
                              stop?.day === day &&
                              stop.positionId === position.id
                            }
                            locked={locked}
                            onFocus={() => {
                              if (!isActive) onActive(cell);
                            }}
                            onKeyDown={(event) => onKeyDown(event, cell)}
                            onOpen={() => {
                              // Has focus again once the shifts are closed.
                              focusCell(cell);
                              onOpen(cell);
                            }}
                            onStep={(by) => {
                              step(cell, by);
                              // Back to the number, so it can be typed over.
                              focusCell(cell);
                            }}
                            onStartFill={
                              onFillRow && !locked
                                ? () =>
                                    setFillDrag({
                                      positionId: position.id,
                                      fromIdx: dayIdx,
                                      toIdx: dayIdx,
                                    })
                                : undefined
                            }
                          />
                        )}
                      </td>
                    );
                  })}
                  <td className="wn-week">{incomplete ? "–" : week}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Shifts needed</th>
              {days.map(({ day, missing, shifts: count }) => (
                <td key={day} className={weekendClass(day)}>
                  {missing ? "–" : count}
                </td>
              ))}
              <td className="wn-week">
                {incomplete
                  ? "–"
                  : days.reduce((sum, day) => sum + day.shifts, 0)}
              </td>
            </tr>
            <tr>
              <th scope="row">Hours needed</th>
              {days.map(({ day, missing, minutes }) => (
                <td key={day} className={weekendClass(day)}>
                  {missing ? "–" : hoursText(minutes)}
                </td>
              ))}
              <td className="wn-week">
                {incomplete
                  ? "–"
                  : hoursText(days.reduce((sum, day) => sum + day.minutes, 0))}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

const weekendClass = (day: Weekday) =>
  day === "saturday" || day === "sunday" ? "is-weekend" : undefined;

function NeedCell({
  id,
  label,
  lines,
  before,
  shifts,
  isActive,
  isFillPreview,
  isStop,
  locked,
  onFocus,
  onKeyDown,
  onOpen,
  onStep,
  onStartFill,
}: {
  id: string;
  label: string;
  lines: readonly NeedLine[];
  before: number | null;
  shifts: ShiftsById;
  isActive: boolean;
  isFillPreview: boolean;
  isStop: boolean;
  locked: boolean;
  onFocus: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onOpen: () => void;
  onStep: (by: number) => void;
  onStartFill?: (() => void) | undefined;
}) {
  // − and + appear under the pointer when a press picks the cell, so the
  // second press of a double click can land on one.
  const justPicked = useRef(false);
  function press(event: MouseEvent, by: number) {
    if (!justPicked.current || event.detail < 2) onStep(by);
    else if (event.detail === 2) onOpen();
  }
  const total = cellTotal(lines);
  const main = mainLine(lines);
  const tone = main && shiftTimeOfDay(shifts.get(main.shiftId));
  const times = lines
    .map((line) => {
      const hours = shiftClock(shifts.get(line.shiftId));
      return lines.length > 1 ? `${line.count} on ${hours}` : hours;
    })
    .join(", ");
  const className = [
    "wn-cell",
    tone && timeOfDayClass[tone],
    isActive && "is-active",
    isFillPreview && "is-fill-preview",
    before !== null && "is-changed",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={className}
      onMouseDownCapture={(event) => {
        if (event.detail === 1) justPicked.current = !isActive;
      }}
    >
      {isActive && (
        <button
          type="button"
          className="wn-step"
          tabIndex={-1}
          aria-label={`One less, ${label}`}
          aria-disabled={locked || total === 0}
          onClick={(event) => press(event, -1)}
        >
          −
        </button>
      )}
      <button
        type="button"
        className="wn-number"
        data-cell={id}
        tabIndex={isStop ? 0 : -1}
        title={times || undefined}
        aria-label={[
          `${label}: ${total}`,
          times,
          before !== null && `not saved, was ${before}`,
        ]
          .filter(Boolean)
          .join(", ")}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          event.currentTarget.focus();
          // Enter or Space opens the shifts. A mouse press only picks the cell.
          if (event.detail === 0) onOpen();
        }}
        onDoubleClick={onOpen}
      >
        {total === 0 && !isActive ? "·" : total}
        {lines.length > 1 && (
          <span className="wn-split-pips" aria-hidden="true">
            {lines.map((line) => {
              const lineTone = shiftTimeOfDay(shifts.get(line.shiftId));
              return (
                <i
                  key={line.shiftId}
                  className={lineTone ? timeOfDayClass[lineTone] : undefined}
                />
              );
            })}
          </span>
        )}
      </button>
      {isActive && (
        <button
          type="button"
          className="wn-step"
          tabIndex={-1}
          aria-label={`One more, ${label}`}
          aria-disabled={locked || total >= MAX_NEEDED}
          onClick={(event) => press(event, 1)}
        >
          +
        </button>
      )}
      {isActive && onStartFill && (
        <span
          role="presentation"
          className="wn-fill-handle"
          title="Drag across weekdays to copy this cell"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onStartFill();
          }}
        />
      )}
    </div>
  );
}
