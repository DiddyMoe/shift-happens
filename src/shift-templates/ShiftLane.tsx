import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { formatHours } from "../lib/duration";
import type { ShiftTemplate, ShiftTemplateData } from "../lib/shiftTemplates";
import { timeOfDayClass } from "../lib/timeOfDay";
import {
  axisPercent,
  shiftGroup,
  shiftSpan,
  shiftTitle,
  stepTimes,
  timesText,
  type ShiftTimes,
  type Span,
} from "./shiftDraft";
import type { ShiftUse } from "./shiftUsage";

/** Room the four step buttons need beside a bar. */
const STEPS_WIDTH = 246;
/** A bar shorter than this shows its times beside it. */
const NARROW_BAR = 84;

type StepShift = (end: keyof ShiftTimes, direction: 1 | -1) => void;

function lineOf(row: ShiftTemplate, use: ShiftUse | null | undefined) {
  if (row.archived_at !== null) return "Archived";
  if (row.active_status === "inactive") return "Inactive";
  if (use === undefined) return "";
  return use ? use.where : <b>Not used</b>;
}

/** One shift on the clock. Only the selected one gets `draft`, always with
 * times that can be drawn. */
export const ShiftLane = memo(function ShiftLane({
  row,
  use,
  axis,
  selected,
  draft,
  paidMinutes,
  onSelect,
  onStep,
  onDragTimes,
  onDragActiveChange,
}: {
  row: ShiftTemplate;
  /** Null when nothing asks for this shift, undefined while that is unknown. */
  use: ShiftUse | null | undefined;
  axis: Span;
  selected: boolean;
  draft?: ShiftTemplateData | undefined;
  paidMinutes: number | null;
  onSelect: (row: ShiftTemplate) => void;
  onStep: StepShift;
  onDragTimes?: ((times: Partial<ShiftTimes>) => void) | undefined;
  onDragActiveChange?: ((active: boolean) => void) | undefined;
}) {
  const lane = useRef<HTMLLIElement>(null);
  // Its buttons can make the lane taller, and the bar at the bottom of the
  // window must not cover them.
  useEffect(() => {
    if (selected) lane.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const saved = shiftSpan(row);
  const shown = draft ?? row;
  const span = shiftSpan(shown);
  const moved = timesText(shown) !== timesText(row);
  const off = row.active_status === "inactive";
  const place = (at: Span): CSSProperties => ({
    left: `${axisPercent(at.start, axis)}%`,
    width: `${axisPercent(at.end, axis) - axisPercent(at.start, axis)}%`,
  });
  return (
    <li
      ref={lane}
      className={`shift-lane${selected ? " is-selected" : ""}${off || use === null ? " is-unused" : ""}`}
    >
      <button
        type="button"
        className="shift-lane-name"
        data-shift={row.id}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(row)}
      >
        <strong>{shiftTitle(shown) || shiftTitle(row)}</strong>
        <span>{moved ? `Was ${timesText(row)}` : lineOf(row, use)}</span>
      </button>
      <LaneTrack
        axis={axis}
        span={span}
        onDragTimes={
          selected && row.archived_at === null && span ? onDragTimes : undefined
        }
        onDragActiveChange={
          selected && row.archived_at === null && span
            ? onDragActiveChange
            : undefined
        }
        steps={
          selected && row.archived_at === null && span
            ? {
                start: axisPercent(span.start, axis),
                end: axisPercent(span.end, axis),
                times: shown,
                onStep,
              }
            : null
        }
      >
        {moved && saved && (
          <span
            className="shift-bar-was"
            style={place(saved)}
            aria-hidden="true"
          />
        )}
        {span && (
          <span
            className={`shift-bar ${timeOfDayClass[shiftGroup(shown)]}${axisPercent(span.end, axis) > 80 ? " is-late" : ""}`}
            style={place(span)}
          >
            <span>{timesText(shown)}</span>
          </span>
        )}
      </LaneTrack>
      <span className="shift-lane-hours">
        {paidMinutes !== null && <b>{formatHours(paidMinutes)}</b>}
        {moved && <small>was {formatHours(row.paid_minutes)}</small>}
      </span>
    </li>
  );
});

function LaneTrack({
  axis,
  span,
  onDragTimes,
  onDragActiveChange,
  steps,
  children,
}: {
  axis: Span;
  span: Span | null;
  onDragTimes?: ((times: Partial<ShiftTimes>) => void) | undefined;
  onDragActiveChange?: ((active: boolean) => void) | undefined;
  /** The bar's two edges, in percent of the track. */
  steps: {
    start: number;
    end: number;
    times: ShiftTimes;
    onStep: StepShift;
  } | null;
  children: ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [dragging, setDragging] = useState<keyof ShiftTimes | "move" | null>(
    null,
  );
  const open = steps !== null;
  useLayoutEffect(() => {
    const element = track.current;
    if (!open || !element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);

  function startDrag(
    mode: keyof ShiftTimes | "move",
    startEvent: React.PointerEvent,
  ) {
    if (!onDragTimes || !span || !track.current) return;
    startEvent.preventDefault();
    startEvent.stopPropagation();
    const rect = track.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    // Snapshot the axis & span at pointerdown so rescaling never jitters under cursor.
    const lockedAxis = { start: axis.start, end: axis.end };
    const startSpan = { start: span.start, end: span.end };
    const startClientX = startEvent.clientX;
    setDragging(mode);
    onDragActiveChange?.(true);
    const formatMin = (m: number) => {
      const wrapped = ((m % 1440) + 1440) % 1440;
      const hh = String(Math.floor(wrapped / 60)).padStart(2, "0");
      const mm = String(wrapped % 60).padStart(2, "0");
      return `${hh}${mm}`;
    };
    const onMove = (e: PointerEvent) => {
      if (mode === "move") {
        const deltaPx = e.clientX - startClientX;
        const deltaMin =
          (deltaPx / rect.width) * (lockedAxis.end - lockedAxis.start);
        const snappedDelta = Math.round(deltaMin / 15) * 15;
        onDragTimes({
          start_time: formatMin(startSpan.start + snappedDelta),
          end_time: formatMin(startSpan.end + snappedDelta),
        });
        return;
      }
      const ratio = Math.max(
        0,
        Math.min(1, (e.clientX - rect.left) / rect.width),
      );
      const raw =
        lockedAxis.start + ratio * (lockedAxis.end - lockedAxis.start);
      const snapped = Math.round(raw / 15) * 15;
      const nextStart = mode === "start_time" ? snapped : startSpan.start;
      const nextEnd = mode === "end_time" ? snapped : startSpan.end;
      const len = nextEnd - nextStart;
      if (len >= 60 && len < 1440) {
        onDragTimes({ [mode]: formatMin(snapped) });
      }
    };
    const onUp = () => {
      setDragging(null);
      onDragActiveChange?.(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }
  // Beside the bar when they fit there, otherwise on a line of their own.
  const place = !steps
    ? null
    : ((steps.end - steps.start) / 100) * width < NARROW_BAR
      ? "below"
      : (1 - steps.end / 100) * width >= STEPS_WIDTH
        ? "after"
        : (steps.start / 100) * width >= STEPS_WIDTH
          ? "before"
          : "below";
  // The buttons follow the bar, except while the pointer is on them: the next
  // click has to land on the same button.
  const [held, setHeld] = useState<{ place: string; at: number } | null>(null);
  if (!open && held) setHeld(null);
  const at = !steps ? 0 : place === "before" ? steps.start : steps.end;
  const now = place && (held ?? { place, at });
  return (
    <div
      ref={track}
      className={`shift-track${now && now.place === "below" ? " has-steps-below" : ""}${dragging ? (dragging === "move" ? " is-moving" : " is-dragging") : ""}`}
    >
      {children}
      {steps && onDragTimes && (
        <>
          <span
            role="presentation"
            className={`shift-drag-body${dragging === "move" ? " is-active" : ""}`}
            style={{
              left: `${steps.start}%`,
              width: `${Math.max(0, steps.end - steps.start)}%`,
            }}
            title="Drag bar to slide shift preserving duration (snaps to 15 min)"
            onPointerDown={(e) => startDrag("move", e)}
          />
          <span
            role="presentation"
            className={`shift-drag-handle is-start${dragging === "start_time" ? " is-active" : ""}`}
            style={{ left: `${steps.start}%` }}
            title="Drag to adjust start time (snaps to 15 min)"
            onPointerDown={(e) => startDrag("start_time", e)}
          />
          <span
            role="presentation"
            className={`shift-drag-handle is-end${dragging === "end_time" ? " is-active" : ""}`}
            style={{ left: `${steps.end}%` }}
            title="Drag to adjust end time (snaps to 15 min)"
            onPointerDown={(e) => startDrag("end_time", e)}
          />
        </>
      )}
      {steps && now && width > 0 && (
        <div
          className={`shift-steps is-${now.place}`}
          style={{ "--at": `${now.at}%` } as CSSProperties}
          onPointerEnter={() => setHeld(now)}
          onPointerLeave={() => setHeld(null)}
        >
          <Steps
            label="Start"
            end="start_time"
            times={steps.times}
            onStep={steps.onStep}
          />
          <Steps
            label="End"
            end="end_time"
            times={steps.times}
            onStep={steps.onStep}
          />
        </div>
      )}
    </div>
  );
}

function Steps({
  label,
  end,
  times,
  onStep,
}: {
  label: string;
  end: keyof ShiftTimes;
  times: ShiftTimes;
  onStep: StepShift;
}) {
  const button = (direction: 1 | -1) => (
    <button
      type="button"
      aria-label={`${label} 15 minutes ${direction < 0 ? "earlier" : "later"}`}
      aria-disabled={stepTimes(times, end, direction) === times || undefined}
      onClick={() => onStep(end, direction)}
    >
      {direction < 0 ? "−" : "+"}
    </button>
  );
  return (
    <span>
      {label}
      {button(-1)}
      {button(1)}
    </span>
  );
}
