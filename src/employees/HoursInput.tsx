import { useEffect, useRef, useState } from "react";
import { minutesToHoursInput, parseHoursInput } from "../lib/duration";
import { useAnnouncement } from "../lib/announce";

/**
 * Paid time entered in hours ("40", "7.5", "7:30") and saved as whole minutes, so
 * 40 h is exactly 2400 minutes. The typed text is kept as typed; it is only
 * replaced when the saved value changes underneath it.
 */
export function HoursInput({
  label,
  minutes,
  onChange,
}: {
  label: string;
  minutes: number | null;
  onChange: (minutes: number | null) => void;
}) {
  const [text, setText] = useState(() => minutesToHoursInput(minutes));
  const [shown, setShown] = useState(minutes);
  const [touched, setTouched] = useState(false);
  if (shown !== minutes) {
    setShown(minutes);
    if (parseHoursInput(text) !== minutes)
      setText(minutesToHoursInput(minutes));
  }
  const input = useRef<HTMLInputElement>(null);
  const parsed = parseHoursInput(text);
  const error =
    text !== "" && parsed === null
      ? "Enter hours like 40, 7.5 or 7:30."
      : parsed === 0
        ? "Enter more than 0 hours."
        : "";
  useEffect(() => {
    input.current?.setCustomValidity(error);
  }, [error]);
  useAnnouncement(touched ? error : "");
  return (
    <label>
      {label}
      <input
        ref={input}
        type="text"
        inputMode="decimal"
        placeholder="7.5 or 7:30"
        required
        aria-invalid={touched && error ? true : undefined}
        value={text}
        onBlur={() => setTouched(true)}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parseHoursInput(e.target.value));
        }}
      />
      {touched && error && <span className="field-error">{error}</span>}
    </label>
  );
}
