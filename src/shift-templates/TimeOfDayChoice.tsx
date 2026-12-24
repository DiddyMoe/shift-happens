import type { TimeOfDay } from "../lib/employees";
import { TIMES_OF_DAY, timeOfDayTitle } from "../lib/timeOfDay";

export function TimeOfDayChoice({
  value,
  disabled,
  onChange,
}: {
  value: TimeOfDay;
  disabled: boolean;
  onChange: (value: TimeOfDay) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label="Time of day">
      {TIMES_OF_DAY.map((time) => (
        <button
          key={time}
          type="button"
          disabled={disabled}
          aria-pressed={value === time}
          onClick={() => onChange(time)}
        >
          {timeOfDayTitle[time]}
        </button>
      ))}
    </div>
  );
}
