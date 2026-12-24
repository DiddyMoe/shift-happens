import { useId, useState } from "react";
import { activeStatusLabels, type ActiveStatus } from "../lib/records";
import { parseFlexibleTime } from "../lib/localTime";
import { notesError } from "../lib/text";
import { useAnnouncement } from "../lib/announce";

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
  const labelId = useId();
  return (
    <div className="field-group">
      <span className="field-label" id={labelId}>
        {label}
      </span>
      <div
        className="segmented segmented-fill"
        role="group"
        aria-labelledby={labelId}
        aria-describedby={describedBy}
      >
        {(["active", "inactive"] as const).map((status) => (
          <button
            key={status}
            type="button"
            disabled={disabled}
            aria-pressed={value === status}
            onClick={() => onChange(status)}
          >
            {activeStatusLabels[status]}
          </button>
        ))}
      </div>
    </div>
  );
}

export function DisplayLabelField({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (label: string | null) => void;
}) {
  const count = Array.from(value?.trim() ?? "").length;
  const tooLong = count > 120;
  useAnnouncement(
    tooLong ? "Use at most 120 characters for the display label." : "",
  );
  return (
    <label>
      <span className="field-label-row">
        <span>Display label (optional)</span>
        {count >= 100 && (
          <span className={tooLong ? "field-count is-error" : "field-count"}>
            {count}/120
          </span>
        )}
      </span>
      <input
        maxLength={240}
        value={value ?? ""}
        aria-invalid={tooLong || undefined}
        ref={(input) =>
          input?.setCustomValidity(
            tooLong ? "Use at most 120 characters for the display label." : "",
          )
        }
        onChange={(event) => onChange(event.target.value || null)}
      />
      {tooLong && (
        <span className="field-error">
          Use at most 120 characters for the display label.
        </span>
      )}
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
  useAnnouncement(error);
  return (
    <>
      <textarea
        aria-label={label}
        aria-invalid={error ? true : undefined}
        rows={rows}
        maxLength={8000}
        ref={(input) => input?.setCustomValidity(error)}
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span className="field-error">{error}</span>}
    </>
  );
}

interface StatusAndNotes {
  active_status: ActiveStatus;
  notes: string | null;
}

export function StatusAndNotesFields({
  value,
  onChange,
  statusDisabled = false,
  rows = 3,
}: {
  value: StatusAndNotes;
  onChange: (patch: Partial<StatusAndNotes>) => void;
  statusDisabled?: boolean;
  rows?: number;
}) {
  return (
    <>
      <ActiveStatusField
        disabled={statusDisabled}
        value={value.active_status}
        onChange={(active_status) => onChange({ active_status })}
      />
      <label className="span-all">
        Notes
        <NotesInput
          value={value.notes}
          rows={rows}
          onChange={(text) => onChange({ notes: text || null })}
        />
      </label>
    </>
  );
}

const QUICK_TIMES = ["0700", "1500", "1900", "2300"] as const;

export function TimeInput({
  value,
  start,
  describedBy,
  showPresets = false,
  onChange,
}: {
  value: string | null;
  /** End times may roll into tomorrow but may not equal the start. */
  start?: string | null;
  describedBy?: string;
  /** Optional hospital shift-boundary quick chips (0700 / 1500 / 1900 / 2300). */
  showPresets?: boolean;
  /** `whole` is false while the text can still grow into another time: "09"
   * is 0900 already, but may become 0930. */
  onChange: (time: string | null, whole: boolean) => void;
}) {
  const [raw, setRaw] = useState(value ?? "");
  const [prevValue, setPrevValue] = useState(value);
  const [touched, setTouched] = useState(false);

  // Adjust the text during render when the value prop changes. A value
  // that matches what the typed text parses to is the echo of our own
  // onChange (callers may echo an unparsed entry as null or ""), so the
  // text stays; any other value came from outside and replaces it.
  if (value !== prevValue) {
    setPrevValue(value);
    const typed = parseFlexibleTime(raw);
    const echo = value === typed || (typed === null && !value);
    if (!echo) setRaw(value ?? "");
  }

  const parsed = parseFlexibleTime(raw);
  const sameAsStart = Boolean(start && parsed && start === parsed);
  const invalidText = raw.trim() !== "" && parsed === null;
  const error = sameAsStart
    ? "Start and end times must be different."
    : invalidText
      ? "Enter a 24h time like 0700, 1930, or 7:30p."
      : "";
  useAnnouncement(touched ? error : "");

  return (
    <span className="time-input-wrap">
      <input
        type="text"
        inputMode="numeric"
        required
        placeholder="HHMM (e.g. 0700)"
        className="time-input-field"
        aria-describedby={describedBy}
        aria-invalid={touched && error ? true : undefined}
        value={raw}
        ref={(input) => input?.setCustomValidity(error)}
        onChange={(event) => {
          const next = event.target.value;
          setRaw(next);
          onChange(parseFlexibleTime(next), !/^\s*\d{1,3}\s*$/.test(next));
        }}
        onBlur={() => {
          setTouched(true);
          // Forms store unparsed text as null or "", so it stays with its
          // error. A caller that kept its time instead gets that time back.
          setRaw(parsed || value || raw);
        }}
      />
      {showPresets && (
        <span className="time-presets">
          {QUICK_TIMES.map((preset) => (
            <button
              key={preset}
              type="button"
              className={
                parsed === preset ? "time-preset is-active" : "time-preset"
              }
              onClick={() => {
                setRaw(preset);
                setTouched(true);
                onChange(preset, true);
              }}
            >
              {preset}
            </button>
          ))}
        </span>
      )}
      {touched && error && <span className="field-error">{error}</span>}
    </span>
  );
}
