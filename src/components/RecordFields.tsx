import { nativeTime, canonicalTime } from "../lib/localTime";
import { LabelSelect } from "../employees/LabelSelect";
import { NOTES_PLACEHOLDER } from "../lib/appManifest";
import { activeStatusLabels, type ActiveStatus } from "../lib/employees";
import { notesError } from "../lib/text";

export function ActiveStatusField({
  label = "Status",
  value,
  onChange,
  disabled = false,
  describedBy,
}: {
  label?: string;
  value: ActiveStatus;
  onChange: (status: ActiveStatus) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  return (
    <LabelSelect
      label={label}
      labels={activeStatusLabels}
      value={value}
      onChange={onChange}
      disabled={disabled}
      describedBy={describedBy}
    />
  );
}

export function DisplayLabelField({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (label: string | null) => void;
}) {
  return (
    <label>
      Display label (optional)
      <input
        maxLength={240}
        value={value ?? ""}
        ref={(input) =>
          input?.setCustomValidity(
            Array.from(value?.trim() ?? "").length > 120
              ? "Use at most 120 characters for the display label."
              : "",
          )
        }
        onChange={(event) => onChange(event.target.value || null)}
      />
    </label>
  );
}

/** A fieldset legend or an enclosing label supplies the visible title. */
export function NotesInput({
  value,
  onChange,
  disabled,
  rows = 3,
  label = "Notes",
}: {
  value: string | null;
  onChange: (text: string) => void;
  disabled?: boolean;
  rows?: number;
  label?: string;
}) {
  const error = notesError(value);
  return (
    <>
      <textarea
        aria-label={label}
        rows={rows}
        maxLength={8000}
        ref={(input) => input?.setCustomValidity(error)}
        placeholder={NOTES_PLACEHOLDER}
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span role="alert">{error}</span>}
    </>
  );
}

export function TimeInput({
  value,
  start,
  describedBy,
  onChange,
}: {
  value: string | null;
  /** End times may roll into tomorrow but may not equal the start. */
  start?: string | null;
  describedBy?: string;
  onChange: (time: string | null) => void;
}) {
  return (
    <input
      type="time"
      required
      step={60}
      aria-describedby={describedBy}
      value={nativeTime(value)}
      ref={(input) =>
        input?.setCustomValidity(
          start && start === value
            ? "Start and end times must be different."
            : "",
        )
      }
      onChange={(event) => onChange(canonicalTime(event.target.value))}
    />
  );
}
