import type { KeyboardEvent } from "react";

/** A number inside a sentence, changed by typing or one step at a time. */
export function Stepper({
  id,
  label,
  text,
  unit,
  value,
  range: [min, max],
  spoken,
  less,
  more,
  invalid,
  disabled = false,
  describedBy,
  onText,
  onStep,
  onDone,
}: {
  id: string;
  label: string;
  text: string;
  unit: string;
  /** Null while the text is not a number the rule can take. */
  value: number | null;
  range: readonly [number, number];
  /** The value with its unit, for a screen reader. */
  spoken: string;
  /** What the two buttons do, such as "One hour less rest". */
  less: string;
  more: string;
  invalid: boolean;
  disabled?: boolean;
  describedBy: string;
  onText: (text: string) => void;
  onStep: (direction: 1 | -1) => void;
  onDone: () => void;
}) {
  const canStep = (direction: 1 | -1) =>
    !disabled &&
    (value === null || (direction < 0 ? value > min : value < max));
  const step = (direction: 1 | -1) => {
    if (canStep(direction)) onStep(direction);
  };
  function onKeyDown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    step(event.key === "ArrowUp" ? 1 : -1);
  }
  const button = (direction: 1 | -1) => (
    <button
      type="button"
      className="rules-step"
      aria-label={direction < 0 ? less : more}
      aria-disabled={!canStep(direction)}
      onClick={() => step(direction)}
    >
      {direction < 0 ? "−" : "+"}
    </button>
  );
  return (
    <span className="rules-stepper" data-invalid={invalid || undefined}>
      {button(-1)}
      <label className="rules-stepper-value">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          role="spinbutton"
          size={Math.max(2, text.length)}
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value ?? undefined}
          aria-valuetext={value === null ? undefined : spoken}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          value={text}
          disabled={disabled}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={onDone}
        />
        <span aria-hidden="true">{unit}</span>
      </label>
      {button(1)}
    </span>
  );
}
