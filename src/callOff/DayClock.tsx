import {
  Fragment,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
} from "react";
import {
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionWithSlot,
} from "../lib/board";
import type { Assignment } from "../lib/schedules";
import { capitalize } from "../lib/text";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import {
  clock,
  gapTicks,
  peopleCount,
  type DayGap,
  type GapBar,
  type GapStep,
} from "./dayGap";

const fewPeople = (count: number) =>
  count === 0
    ? "Nobody"
    : count === 1
      ? "One person"
      : capitalize(peopleCount(count));

const stepText = ({ working, missing }: GapStep) =>
  missing ? `${working} of ${working + missing}` : `${working}`;

/** The day of a call-off on one clock: a lane for each shift, and under them
 * how many people are working, with the part that is missing. */
export function DayClock({
  gap,
  targetId,
  position,
  absentName,
  nameOf,
  onSelectShift,
}: {
  gap: DayGap;
  targetId: string;
  position: string;
  absentName: string;
  /** What a sentence calls whoever has a shift. */
  nameOf: (shift: Assignment) => string;
  onSelectShift?: ((shift: Assignment) => void) | undefined;
}) {
  const { axis, lanes, steps, thin, covered } = gap;
  const box = useRef<HTMLDivElement>(null);
  const length = axis.end - axis.start;
  const place = (start: number, end = start) =>
    ({
      left: `${((start - axis.start) / length) * 100}%`,
      ...(end > start && { width: `${((end - start) / length) * 100}%` }),
    }) satisfies CSSProperties;
  const ticks = useMemo(() => gapTicks(axis), [axis]);
  const longest = Math.max(2, ...lanes.map((lane) => lane.label.length));
  const most = Math.max(1, ...steps.map((s) => s.working + s.missing));

  // A long day scrolls in its own box, under the clock and behind the chart.
  // Start where the shift this is about can be seen between the two. In a
  // narrow window the box does not scroll and this does nothing.
  useLayoutEffect(() => {
    const view = box.current;
    const lane = view?.querySelector(`[data-lane="${CSS.escape(targetId)}"]`);
    const top = view?.firstElementChild;
    const chart = view?.lastElementChild;
    if (!lane || !top || !chart) return;
    const at = lane.getBoundingClientRect();
    const above = top.getBoundingClientRect().bottom - at.top;
    const below =
      at.bottom -
      Math.min(
        view.getBoundingClientRect().bottom,
        chart.getBoundingClientRect().top,
      );
    if (above > 0) view.scrollTop -= above + 8;
    else if (below > 0) view.scrollTop += below + 8;
  }, [targetId]);

  function bar(item: GapBar, index: number, bars: readonly GapBar[]) {
    const { shift, start, end, carried, empty } = item;
    const target = shift.id === targetId;
    const visibleStart = Math.max(start, axis.start);
    const visibleEnd = Math.min(end, axis.end);
    const time = boardShiftClock(shift);
    const name = !empty
      ? employeeLabel(shift)
      : target
        ? "Nobody yet"
        : isOpen(shift)
          ? "Open"
          : `${employeeLabel(shift)} is out`;
    const was = target && empty ? `was ${absentName}` : "";
    const text = [
      positionWithSlot(shift),
      name,
      was,
      carried
        ? `${time}, ${start < axis.start ? "from the day before" : "the next day"}`
        : time,
    ]
      .filter(Boolean)
      .join(", ");
    const isNarrow = carried && (visibleEnd - visibleStart) / length <= 0.12;
    const room = ((bars[index + 1]?.start ?? axis.end) - visibleEnd) / length;
    const barClass = `clock-bar co-bar ${timeOfDayClass[timeOfDayOf(shift)]}${empty ? " is-open" : ""}${carried ? " is-carried" : ""}${target && !empty ? " is-marked" : ""}${!carried && onSelectShift ? " is-clickable" : ""}`;
    const barContent = (
      <>
        <span className="visually-hidden">{text}</span>
        {!isNarrow && (
          <span className="co-bar-text" aria-hidden="true">
            <b>{name}</b>
            <span>{time}</span>
            {was && <em>{was}</em>}
          </span>
        )}
      </>
    );
    const drawn =
      !carried && onSelectShift ? (
        <button
          key={shift.id}
          type="button"
          className={barClass}
          style={place(visibleStart, visibleEnd)}
          title={`${text} · Click to inspect shift`}
          onClick={() => onSelectShift(shift)}
        >
          {barContent}
        </button>
      ) : (
        <span
          key={shift.id}
          className={barClass}
          style={place(visibleStart, visibleEnd)}
          title={text}
        >
          {barContent}
        </span>
      );
    // The end of last night is too short to write in, so it is named beside it.
    if (!isNarrow || start >= axis.start || empty || room < 0.2) return drawn;
    return (
      <Fragment key={shift.id}>
        {drawn}
        <span
          className="co-beside"
          style={{ ...place(visibleEnd), maxWidth: `${room * 100}%` }}
          aria-hidden="true"
        >
          {nameOf(shift)} until {clock(end)}
        </span>
      </Fragment>
    );
  }

  return (
    <div
      ref={box}
      className="co-clock"
      // The lanes can be more than fit, and then the keyboard scrolls them.
      tabIndex={0}
      role="group"
      aria-label="The day by the hour"
      style={
        {
          "--co-label": `${Math.min(longest, 13)}ch`,
          "--co-lanes": lanes.length,
          "--co-unit": `${Math.min(22, 88 / most)}px`,
        } as CSSProperties
      }
    >
      <div className="clock-axis co-axis" aria-hidden="true">
        {ticks.map(({ minute, major }) => (
          <span
            key={minute}
            className={major ? undefined : "is-minor"}
            style={place(minute)}
          >
            {clock(minute)}
          </span>
        ))}
      </div>
      <div className="co-lanes">
        <div className="co-marks" aria-hidden="true">
          {thin.map(({ start, end, working }) => (
            <div key={start} className="co-thin" style={place(start, end)}>
              <b>{fewPeople(working)}</b>
            </div>
          ))}
          {ticks
            .filter((tick) => tick.major)
            .map(({ minute }) => (
              <i key={minute} style={place(minute)} />
            ))}
        </div>
        <ul>
          {lanes.map((lane) => (
            <li key={lane.key} className="co-lane" data-lane={lane.key}>
              <b aria-hidden="true" title={lane.label}>
                {lane.label}
              </b>
              <div className="clock-lane">{lane.bars.map(bar)}</div>
            </li>
          ))}
        </ul>
      </div>
      <div className="co-people">
        <p>
          <b>People working</b>
          {!covered && (
            <span>
              <i className="co-swatch" aria-hidden="true" /> Hatched: missing
              until someone takes {position}
            </span>
          )}
        </p>
        <div
          className="co-chart"
          role="img"
          aria-label={`People working. ${steps
            .map((s) => `${clock(s.start)} to ${clock(s.end)}: ${stepText(s)}`)
            .join(", ")}.`}
        >
          {steps.map((step) => (
            <div
              key={step.start}
              style={
                {
                  ...place(step.start, step.end),
                  "--n": step.working,
                  "--missing": step.missing,
                } as CSSProperties
              }
            >
              {(step.end - step.start) / length > 0.045 && (
                <span>{stepText(step)}</span>
              )}
              {step.missing > 0 && <u />}
              <s />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
