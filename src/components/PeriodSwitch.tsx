import { PERIOD_WEEKS, type PeriodWeeks } from "../lib/periods";

/** The one switch for how many weeks a calendar shows. */
export function PeriodSwitch({
  value,
  onChange,
  label = "Weeks shown",
  disabled = false,
}: {
  /** Null presses none, for a length the switch does not offer. */
  value: PeriodWeeks | null;
  onChange: (weeks: PeriodWeeks) => void;
  label?: string;
  /** Something has to finish first. The buttons keep the focus meanwhile. */
  disabled?: boolean;
}) {
  return (
    <div className="segmented period-switch" role="group" aria-label={label}>
      {PERIOD_WEEKS.map((weeks) => (
        <button
          key={weeks}
          type="button"
          aria-pressed={weeks === value}
          aria-disabled={disabled || undefined}
          onClick={() => {
            if (!disabled && weeks !== value) onChange(weeks);
          }}
        >
          {weeks === 1 ? "1 week" : `${weeks} weeks`}
        </button>
      ))}
    </div>
  );
}
