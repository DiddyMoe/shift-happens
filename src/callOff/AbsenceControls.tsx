import { positionLabel, type AssignmentIndex } from "../lib/board";
import { dayTitle } from "../lib/handoffWeeks";
import type { Assignment } from "../lib/schedules";
import {
  absenceFrom,
  movedTo,
  needsCover,
  type Absence,
  type AbsencePreset,
} from "./absence";

const presets: readonly { value: AbsencePreset; label: string }[] = [
  { value: "shift", label: "This shift" },
  { value: "day", label: "Whole day" },
  { value: "three_days", label: "3 days" },
  { value: "custom", label: "Other times…" },
];

/** How long they are out, and every shift that this leaves open. */
export function AbsenceControls({
  absence,
  affected,
  target,
  base,
  label,
  onChange,
  onSelect,
  onSomeoneElse,
}: {
  absence: Absence;
  affected: readonly Assignment[];
  target: Assignment | undefined;
  /** The shift that "This shift" and the longer choices start from. */
  base: Assignment | undefined;
  label: AssignmentIndex["label"];
  onChange: (absence: Absence) => void;
  onSelect: (shift: Assignment) => void;
  onSomeoneElse: () => void;
}) {
  function status(shift: Assignment) {
    if (!needsCover(shift, absence.person))
      return label(
        shift.assigned_employee_id!,
        shift.employee_display_name_snapshot ?? "",
      );
    return shift.locked ? "Locked" : "Open";
  }
  return (
    <div className="co-controls">
      <div className="co-window">
        <div className="segmented" role="group" aria-label="How long">
          {presets.map(({ value, label: text }) => (
            <button
              key={value}
              type="button"
              aria-pressed={absence.preset === value}
              onClick={() =>
                onChange(
                  value === "custom" || !base
                    ? { ...absence, preset: value }
                    : {
                        ...absenceFrom(base, absence.person, value),
                        handled: movedTo(absence, base.id).handled,
                      },
                )
              }
            >
              {text}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          onClick={onSomeoneElse}
        >
          Someone else…
        </button>
      </div>
      {absence.preset === "custom" && (
        <div className="co-times">
          {(["from", "to"] as const).map((edge) => (
            <label key={edge}>
              {edge === "from" ? "From" : "Until"}
              <input
                type="datetime-local"
                value={absence[edge]}
                onChange={(e) =>
                  onChange({ ...absence, [edge]: e.target.value })
                }
              />
            </label>
          ))}
        </div>
      )}
      {affected.length > 1 && (
        <div className="co-shifts" role="group" aria-label="Shifts to cover">
          {affected.map((shift) => (
            <button
              key={shift.id}
              type="button"
              className={`btn btn-sm${needsCover(shift, absence.person) ? " is-needed" : ""}`}
              aria-pressed={shift.id === target?.id}
              onClick={() => onSelect(shift)}
            >
              <b>{positionLabel(shift)}</b> {dayTitle(shift.schedule_date)}
              <small>{status(shift)}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
