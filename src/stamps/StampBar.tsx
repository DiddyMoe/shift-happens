import { useEffect, useState, type KeyboardEvent } from "react";
import { CheckIcon } from "../components/icons";
import { positionLabel, shiftClock, type AssignmentIndex } from "../lib/board";
import { dayTitle } from "../lib/handoffWeeks";
import type { Assignment } from "../lib/schedules";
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
/** All that a click on the lit cell in question would mean. A cell has room for
 * one trade-off at most, and for none on a long board. */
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

/** Above the board while open shifts are stamped onto people. */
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
  const { bar, list, numbered, shift, message, problem, skip } = stamps;
  const aimedAt = useAimedAt(stamps.marks);
  const picked = shift?.id;
  useEffect(() => {
    if (picked)
      bar.current
        ?.querySelector('[aria-pressed="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [bar, picked]);

  return (
    <section ref={bar} className="ask-bar stamp-bar" aria-label="Stamp shifts">
      {list.length > 0 && (
        <>
          <b aria-hidden="true">Fill</b>
          <div
            className="stamp-list"
            role="group"
            aria-label="Open shifts"
            onKeyDown={onListKey}
          >
            {list.map((row, index) => {
              const text = (
                <>
                  <b>{positionLabel(row)}</b> {dayTitle(row.schedule_date)},{" "}
                  {shiftClock(row)}
                </>
              );
              const key = index < numbered ? String(index + 1) : undefined;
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
        </>
      )}
      <p className={`stamp-text${problem === "error" ? " is-error" : ""}`}>
        <span className={stamps.isChecking ? "stamp-wait" : undefined}>
          {aimedAt ||
            (message ?? (stamps.isChecking && "Checking who can take it…"))}
        </span>
      </p>
      <div className="stamp-actions">
        {problem === "nobody" && skip && (
          <button type="button" className="btn btn-sm" onClick={skip}>
            Skip to the next
          </button>
        )}
        {problem === "nobody" && shift && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onWhy(shift)}
          >
            See why
          </button>
        )}
        {problem === "error" && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              // This button goes with the error, so focus has to move first.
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
