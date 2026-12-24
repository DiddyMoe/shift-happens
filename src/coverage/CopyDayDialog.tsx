import { useId, useState } from "react";
import { ModalDialog } from "../components/ModalDialog";
import { shortWeekdays, sundayFirst, weekdayLabels } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";

/** Copies one day's numbers to other days as unsaved changes. */
export function CopyDayDialog({
  start,
  days,
  onCopy,
  onClose,
}: {
  start: Weekday;
  /** The days that can be read and changed. */
  days: readonly Weekday[];
  onCopy: (from: Weekday, to: readonly Weekday[]) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const [from, setFrom] = useState(start);
  const [chosen, setChosen] = useState<ReadonlySet<Weekday>>(new Set());
  const to = days.filter((day) => day !== from && chosen.has(day));
  return (
    <ModalDialog
      className="dialog"
      aria-labelledby={titleId}
      busy={false}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (to.length) onCopy(from, to);
        }}
      >
        <header className="dialog-head">
          <h2 id={titleId}>Copy a day</h2>
        </header>
        <label className="wn-copy-from">
          Copy
          <select
            value={from}
            onChange={(event) => {
              const day = days.find((d) => d === event.target.value);
              if (day) setFrom(day);
            }}
          >
            {days.map((day) => (
              <option key={day} value={day}>
                {weekdayLabels[day]}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="wn-copy-to">
          <legend>To</legend>
          {days
            .filter((day) => day !== from)
            .map((day) => (
              <label key={day}>
                <input
                  type="checkbox"
                  checked={chosen.has(day)}
                  aria-label={weekdayLabels[day]}
                  onChange={(event) =>
                    setChosen((previous) => {
                      const next = new Set(previous);
                      if (event.target.checked) next.add(day);
                      else next.delete(day);
                      return next;
                    })
                  }
                />
                {shortWeekdays[sundayFirst.indexOf(day)]}
              </label>
            ))}
        </fieldset>
        <p>
          Those days get the same numbers and shifts as {weekdayLabels[from]}.
          Nothing is saved until you press Save.
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            aria-disabled={!to.length}
          >
            Copy
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
