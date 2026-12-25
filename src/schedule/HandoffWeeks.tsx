import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import {
  boardShiftClock,
  employeeLabel,
  positionLabel,
  positionWithSlot,
  weekSpanLabel,
} from "../lib/board";
import { shortWeekdays } from "../lib/calendar";
import {
  dayTitle,
  handoffTicks,
  type ClockDay,
  type ClockShift,
  type ClockWeek,
  type HandoffWeeksModel,
} from "../lib/handoffWeeks";
import { minutesClock } from "../lib/localTime";
import type { PeriodWeeks } from "../lib/periods";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import type { AssignmentIssue } from "../lib/validation";

type Issues = ReadonlyMap<string, AssignmentIssue> | undefined;

const enabled = "button:enabled";

/** Every shift of the shown weeks on one clock, a day at a time. */
export function HandoffWeeks({
  model,
  weeks,
  date,
  startDate,
  issues,
  selectedId,
  focusRequest,
  onOpenDay,
  onSelect,
}: {
  model: HandoffWeeksModel;
  weeks: PeriodWeeks;
  /** The day the board is on. */
  date: string;
  startDate: string;
  issues: Issues;
  selectedId: string;
  focusRequest: number;
  onOpenDay: (date: string) => void;
  onSelect: ((assignment: Assignment) => void) | undefined;
}) {
  const [personId, setPersonId] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const stop = useRef<HTMLButtonElement | null>(null);
  const ticks = useMemo(
    () => handoffTicks(model, weeks === 1 ? 120 : 240),
    [model, weeks],
  );
  const peopleOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const week of model.weeks)
      for (const day of week.days)
        for (const s of day.shifts)
          if (!s.open && s.assignment.assigned_employee_id)
            byId.set(
              s.assignment.assigned_employee_id,
              employeeLabel(s.assignment),
            );
    return [...byId.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [model]);
  const person = useMemo(() => {
    if (!personId) return null;
    const shifts = model.weeks.flatMap((week) =>
      week.days.flatMap((day) =>
        day.shifts.filter((s) => isPerson(s, personId)),
      ),
    );
    const first = shifts[0];
    return first
      ? { name: employeeLabel(first.assignment), shifts: shifts.length }
      : null;
  }, [model, personId]);
  // Their last shift here can be moved, or another period shown.
  const shownPerson = person ? personId : null;

  // One Tab stop for the whole calendar. It moves on the button itself, so
  // the arrow keys do not draw several hundred bars again.
  useLayoutEffect(() => {
    if (stop.current?.isConnected && stop.current.matches(enabled)) return;
    markStop(box.current?.querySelector<HTMLButtonElement>(enabled) ?? null);
  });
  function markStop(button: HTMLButtonElement | null) {
    if (stop.current && stop.current !== button) stop.current.tabIndex = -1;
    if (button) button.tabIndex = 0;
    stop.current = button;
  }

  // Bring the board's day into view when the weeks or that day change. A day
  // that is already partly visible stays where it is. Otherwise its week goes
  // to the top of the box, or higher if the day would still be below the box.
  const firstShown = model.weeks[0]?.first;
  const placed = useRef("");
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    const shown = `${firstShown} ${weeks}`;
    const opening = placed.current !== shown;
    placed.current = shown;
    const day = root.querySelector<HTMLElement>(`[data-day="${date}"]`);
    const days = day?.closest<HTMLElement>(".hw-days");
    const week = day?.closest<HTMLElement>("[data-week]");
    if (!day || !days || !week) return;
    const frame = root.getBoundingClientRect();
    const place = day.getBoundingClientRect();
    const weekTop = week.getBoundingClientRect().top;
    // The week's heading and clock stay over the top of the box.
    const top = frame.top + days.getBoundingClientRect().top - weekTop;
    if (opening || place.bottom <= top || place.top >= frame.bottom)
      root.scrollTop += Math.max(
        weekTop - frame.top,
        Math.min(place.bottom - frame.bottom, place.top - top),
      );
  }, [date, firstShown, weeks]);

  // Follow a shift chosen elsewhere, such as the next one to check.
  useEffect(() => {
    if (!selectedId) return;
    box.current
      ?.querySelector(`[data-shift="${CSS.escape(selectedId)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId, focusRequest]);

  // On the document, so this comes before the workspace's Escape, which
  // closes the panel.
  useEffect(() => {
    if (!shownPerson) return;
    function escape(event: globalThis.KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      event.preventDefault();
      setPersonId(null);
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [shownPerson]);

  function onFocus(event: FocusEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLButtonElement) markStop(event.target);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      !(event.target instanceof HTMLButtonElement)
    )
      return;
    const row = event.target.closest("[data-row]");
    if (!row) return;
    const inRow = (of: Element | null | undefined) =>
      of ? [...of.querySelectorAll<HTMLButtonElement>(enabled)] : [];
    const at = inRow(row).indexOf(event.target);
    let next: HTMLButtonElement | undefined;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
      case "Home":
      case "End": {
        const rows = [
          ...event.currentTarget.querySelectorAll("[data-row]"),
        ].filter((r) => r.querySelector(enabled));
        const index = rows.indexOf(row);
        const target =
          event.key === "Home"
            ? rows[0]
            : event.key === "End"
              ? rows.at(-1)
              : rows[index + (event.key === "ArrowDown" ? 1 : -1)];
        const buttons = inRow(target);
        next = buttons[Math.min(at, buttons.length - 1)];
        break;
      }
      case "ArrowRight":
        next =
          inRow(row)[at + 1] ??
          (row.matches("h3") ? inRow(row.closest("[data-day]"))[1] : undefined);
        break;
      case "ArrowLeft":
        next =
          at > 0
            ? inRow(row)[at - 1]
            : inRow(row.closest("[data-day]")?.querySelector("h3"))[0];
        break;
      default:
        return;
    }
    event.preventDefault();
    next?.focus();
  }

  const axisStyle = (minute: number) =>
    ({
      "--at": (minute - model.start) / (model.end - model.start),
    }) as CSSProperties;

  return (
    <div className="handoff-weeks" data-weeks={weeks}>
      {peopleOptions.length > 0 && (
        <div className="hw-toolbar">
          <label className="hw-person-filter">
            <span>Highlight person</span>
            <select
              aria-label="Highlight one person's shifts"
              value={shownPerson ?? ""}
              onChange={(e) => setPersonId(e.target.value || null)}
            >
              <option value="">Everyone ({peopleOptions.length} staff)</option>
              {peopleOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {person && (
            <span className="hw-person-pill">
              <b>{person.name}</b> · {plural(person.shifts, "shift")}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setPersonId(null);
                  stop.current?.focus();
                }}
              >
                Show everyone
              </button>
            </span>
          )}
          <span className="fine-print">
            Click any date to inspect hour-by-hour handoffs.
          </span>
        </div>
      )}
      <p id="handoff-weeks-keys" className="visually-hidden">
        Use the arrow keys to move between shifts. Right goes to the name, left
        to the day.
      </p>
      <div
        ref={box}
        className="hw-scroll"
        role="group"
        aria-label="Shifts by time of day"
        aria-describedby="handoff-weeks-keys"
        onFocus={onFocus}
        onKeyDown={onKeyDown}
      >
        <div className="hw-grid">
          {model.weeks.map((week) => (
            <section
              key={week.first}
              className="hw-week"
              data-week={week.first}
              aria-label={weekSpanLabel(week.first, week.last)}
            >
              {weeks > 1 && <WeekHead week={week} startDate={startDate} />}
              <div className="hw-axis" aria-hidden="true">
                {ticks.map((tick) => (
                  <span
                    key={tick.minute}
                    className={tick.handoff ? "is-handoff" : undefined}
                    style={axisStyle(tick.minute)}
                  >
                    {minutesClock(tick.minute).replace(":", "")}
                  </span>
                ))}
              </div>
              <div className="hw-days">
                {model.handoffs.map((minute) => (
                  <i
                    key={minute}
                    className="hw-line"
                    aria-hidden="true"
                    style={axisStyle(minute)}
                  />
                ))}
                {week.days.map((day) => (
                  <Day
                    key={day.date}
                    day={day}
                    start={model.start}
                    end={model.end}
                    issues={issues}
                    selectedId={
                      day.shifts.some((s) => s.assignment.id === selectedId)
                        ? selectedId
                        : ""
                    }
                    personId={shownPerson}
                    onOpenDay={onOpenDay}
                    onSelect={onSelect}
                    onPerson={setPersonId}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
      <p className="visually-hidden" role="status">
        {person &&
          `Only ${person.name}'s shifts stand out, ${plural(person.shifts, "shift")}.`}
      </p>
    </div>
  );
}

function isPerson({ open, assignment }: ClockShift, personId: string) {
  return !open && assignment.assigned_employee_id === personId;
}

function WeekHead({ week, startDate }: { week: ClockWeek; startDate: string }) {
  const outside = week.days.every((day) => !day.inRange);
  const short = week.filled < week.needed;
  return (
    <div className="hw-week-head">
      <h2>{weekSpanLabel(week.first, week.last)}</h2>
      {outside && week.needed > 0 && (
        <span>
          {week.last < startDate ? "Previous schedule" : "Next schedule"}
        </span>
      )}
      {week.needed > 0 && (
        <span
          className={`hw-week-total${short ? " is-short" : ""}`}
          title={`${week.filled} of ${plural(week.needed, "shift")} filled`}
        >
          {week.filled}/{week.needed} filled
        </span>
      )}
    </div>
  );
}

const Day = memo(function Day({
  day,
  start,
  end,
  issues,
  selectedId,
  personId,
  onOpenDay,
  onSelect,
  onPerson,
}: {
  day: ClockDay;
  start: number;
  end: number;
  issues: Issues;
  selectedId: string;
  personId: string | null;
  onOpenDay: (date: string) => void;
  onSelect: ((assignment: Assignment) => void) | undefined;
  onPerson: (id: string | null) => void;
}) {
  const needed = day.shifts.length;
  const open = needed - day.filled;
  const title = dayTitle(day.date);
  return (
    <section
      className={[
        "hw-day",
        day.weekday === 0 || day.weekday === 6 ? "is-weekend" : "",
        day.inRange ? "" : "is-outside",
      ]
        .filter(Boolean)
        .join(" ")}
      data-day={day.date}
      aria-label={title}
    >
      <h3 data-row="">
        <button
          type="button"
          tabIndex={-1}
          className="hw-day-open"
          disabled={!day.inRange}
          title={day.inRange ? `Open ${title} hour by hour` : undefined}
          aria-label={`${title}, ${
            needed ? `${day.filled} of ${needed} filled` : "no shifts"
          }${open ? `, ${open} open` : ""}. Open the day`}
          onClick={() => onOpenDay(day.date)}
        >
          <b>
            {shortWeekdays[day.weekday]} {Number(day.date.slice(-2))}
          </b>
          {needed > 0 && (
            <span className={open ? "is-short" : undefined}>
              {day.filled}/{needed} filled
            </span>
          )}
          {open > 0 && <span className="is-short">{open} open</span>}
        </button>
      </h3>
      {needed ? (
        <ul>
          {day.shifts.map((shift) => (
            <Bar
              key={shift.assignment.id}
              shift={shift}
              start={start}
              end={end}
              issue={issues?.get(shift.assignment.id)}
              selected={shift.assignment.id === selectedId}
              personId={personId}
              onSelect={day.inRange ? onSelect : undefined}
              onPerson={onPerson}
            />
          ))}
        </ul>
      ) : (
        <p className="hw-none">
          {day.inRange ? "No shifts" : "Not in this schedule"}
        </p>
      )}
    </section>
  );
});

function Bar({
  shift,
  start,
  end,
  issue,
  selected,
  personId,
  onSelect,
  onPerson,
}: {
  shift: ClockShift;
  start: number;
  end: number;
  issue: AssignmentIssue | undefined;
  selected: boolean;
  personId: string | null;
  onSelect: ((assignment: Assignment) => void) | undefined;
  onPerson: (id: string | null) => void;
}) {
  const { assignment: a, open } = shift;
  const name = open ? "Open" : employeeLabel(a);
  const theirs = personId !== null && isPerson(shift, personId);
  const label = [
    `${positionWithSlot(a)} ${boardShiftClock(a)}`,
    name,
    a.locked ? "Locked" : "",
    ...(issue?.messages ?? []),
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <li data-row="">
      <div
        className={[
          "hw-bar",
          open ? "is-open" : timeOfDayClass[timeOfDayOf(a)],
          selected ? "is-selected" : "",
          personId !== null && !theirs ? "is-dim" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        style={{
          left: `${((shift.start - start) / (end - start)) * 100}%`,
          width: `${((shift.end - shift.start) / (end - start)) * 100}%`,
        }}
      >
        <button
          type="button"
          tabIndex={-1}
          className="hw-shift"
          data-shift={a.id}
          title={label}
          aria-label={label}
          aria-pressed={selected}
          disabled={!onSelect}
          onClick={() => onSelect?.(a)}
        >
          <b>{positionLabel(a)}</b>
          {open && " Open"}
        </button>
        {!open && (
          <button
            type="button"
            tabIndex={-1}
            className="hw-name"
            title={
              theirs ? "Show everyone again" : `Show only ${name}'s shifts`
            }
            aria-pressed={theirs}
            onClick={() => onPerson(theirs ? null : a.assigned_employee_id)}
          >
            {name}
          </button>
        )}
        {issue && !open && (
          <span className="hw-issue" aria-hidden="true">
            {issue.severity === "error" ? "!" : "▲"}
          </span>
        )}
      </div>
    </li>
  );
}
