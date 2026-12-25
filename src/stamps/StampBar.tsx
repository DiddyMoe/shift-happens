import { useEffect, useState, type KeyboardEvent } from "react";
import { CheckIcon } from "../components/icons";
import { positionLabel, shiftClock, type AssignmentIndex } from "../lib/board";
import type { TimeOfDay } from "../lib/employees";
import { dayTitle } from "../lib/handoffWeeks";
import type { Assignment } from "../lib/schedules";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import type { BoardFocus } from "../schedule/boardFocus";
import type { useStamps } from "./useStamps";

/** The arrow keys go along the shifts, and Tab goes past them. */
function onListKey(event: KeyboardEvent<HTMLElement>) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const shifts = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
  ];
  const at = shifts.findIndex((button) => button === event.target);
  const next = {
    ArrowLeft: shifts.at(at - 1),
    ArrowRight: shifts[at + 1] ?? shifts[0],
    Home: shifts[0],
    End: shifts.at(-1),
  }[event.key];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

function markKey(target: unknown) {
  return target instanceof Element
    ? target.closest<HTMLElement>(".sb-mark")?.dataset.boardKey
    : undefined;
}
function useAimedAt(marks: BoardFocus["marks"]) {
  const [key, setKey] = useState<string>();
  useEffect(() => {
    const aim = ({ target }: Event) =>
      setKey(markKey(target) ?? markKey(document.activeElement));
    document.addEventListener("pointerover", aim);
    document.addEventListener("focusin", aim);
    return () => {
      document.removeEventListener("pointerover", aim);
      document.removeEventListener("focusin", aim);
    };
  }, []);
  return key && marks?.get(key.replace("mark-", ""))?.title;
}

const BAND_FILTERS: readonly (readonly ["all" | TimeOfDay, string])[] = [
  ["all", "All"],
  ["day", "Day"],
  ["evening", "Eve"],
  ["night", "Night"],
];

/** Magnetic Brush Tray (Surface 7 Bold): groups open shifts by Day/Eve/Night,
 * dynamically maps 1-9 to remaining unfilled shifts, and offers 1-click clean fill. */
export function StampBar({
  stamps,
  roster,
  onWhy,
  onRetry,
}: {
  stamps: ReturnType<typeof useStamps>;
  roster: AssignmentIndex;
  /** Opens the shift, which says why each person can't take it. */
  onWhy: (shift: Assignment) => void;
  onRetry: () => void;
}) {
  const {
    bar,
    list,
    visibleList,
    bandFilter,
    setBandFilter,
    numbered,
    shift,
    bestClean,
    placeBestClean,
    message,
    problem,
    skip,
  } = stamps;
  const aimedAt = useAimedAt(stamps.marks);
  const picked = shift?.id;
  useEffect(() => {
    if (picked)
      bar.current
        ?.querySelector('[aria-pressed="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [bar, picked]);

  // Dynamic 1-9 key mapping strictly for visible unfilled shifts (matching useStamps).
  const unfilledKeys = new Map<string, string>();
  let keyNum = 1;
  for (const row of visibleList) {
    if (row.open_shift && keyNum <= numbered) {
      unfilledKeys.set(row.id, String(keyNum));
      keyNum += 1;
    }
  }
  const openCount = list.filter((r) => r.open_shift).length;

  return (
    <section ref={bar} className="ask-bar stamp-bar" aria-label="Stamp shifts">
      {list.length > 0 && (
        <div className="stamp-tray-head">
          <b aria-hidden="true">Stamp brush ({openCount} open)</b>
          <div
            className="segmented stamp-band-filter"
            role="group"
            aria-label="Filter stamp brushes by time of day"
          >
            {BAND_FILTERS.map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={bandFilter === val}
                onClick={() => setBandFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {visibleList.length > 0 && (
        <div
          className="stamp-list"
          role="group"
          aria-label="Open shifts"
          onKeyDown={onListKey}
        >
          {visibleList.map((row) => {
            const tod = timeOfDayOf(row);
            const text = (
              <>
                <span
                  className={`tod-swatch ${timeOfDayClass[tod]}`}
                  aria-hidden="true"
                />
                <b>{positionLabel(row)}</b> {dayTitle(row.schedule_date)},{" "}
                {shiftClock(row)}
              </>
            );
            const key = unfilledKeys.get(row.id);
            if (!row.open_shift)
              return (
                <span
                  key={row.id}
                  className="stamp is-placed"
                  title={`${roster.label(row.assigned_employee_id ?? "", "")} has it`}
                >
                  <CheckIcon />
                  <span>{text}</span>
                  <span className="visually-hidden">, filled</span>
                </span>
              );
            return (
              <button
                key={row.id}
                type="button"
                className="stamp"
                aria-pressed={row === shift}
                aria-keyshortcuts={key}
                tabIndex={row === shift ? 0 : -1}
                onClick={() => stamps.pick(row.id)}
              >
                {key && (
                  <span className="stamp-key" aria-hidden="true">
                    {key}
                  </span>
                )}
                <span>{text}</span>
              </button>
            );
          })}
        </div>
      )}
      <p className={`stamp-text${problem === "error" ? " is-error" : ""}`}>
        <span className={stamps.isChecking ? "stamp-wait" : undefined}>
          {aimedAt ||
            (message ?? (stamps.isChecking && "Checking who can take it…"))}
        </span>
      </p>
      <div className="stamp-actions">
        {bestClean && shift && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            title={`Assign ${bestClean.name} (zero warnings) and advance to the next open shift`}
            onClick={placeBestClean}
          >
            Fill with {bestClean.name}
          </button>
        )}
        {problem === "nobody" && skip && (
          <button type="button" className="btn btn-sm" onClick={skip}>
            Skip to next
          </button>
        )}
        {problem === "nobody" && shift && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onWhy(shift)}
          >
            See why / 2-person move
          </button>
        )}
        {problem === "error" && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              bar.current
                ?.querySelector<HTMLElement>("[data-stamps-done]")
                ?.focus();
              onRetry();
            }}
          >
            Try again
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm"
          data-stamps-done
          title="Stop stamping (Esc)"
          onClick={stamps.finish}
        >
          Done
        </button>
      </div>
    </section>
  );
}
