import { PERIOD_WEEKS, type PeriodWeeks } from "../lib/periods";

/** The one switch for how many weeks a calendar shows. */
export function PeriodSwitch({
  value,
  onChange,
  label = "Weeks shown",
}: {
  /** Null presses none, for a length the switch does not offer. */
  value: PeriodWeeks | null;
  onChange: (weeks: PeriodWeeks) => void;
  label?: string;
}) {
  return (
    <div className="segmented period-switch" role="group" aria-label={label}>
      {PERIOD_WEEKS.map((weeks) => (
        <button
          key={weeks}
          type="button"
          aria-pressed={weeks === value}
          onClick={() => {
            if (weeks !== value) onChange(weeks);
          }}
        >
          {weeks === 1 ? "1 week" : `${weeks} weeks`}
        </button>
      ))}
    </div>
  );
}
