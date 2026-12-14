export function SortOrderField({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label>
      Sort order
      <input
        type="number"
        required
        step="1"
        min={-Number.MAX_SAFE_INTEGER}
        max={Number.MAX_SAFE_INTEGER}
        value={Number.isFinite(value) ? value : ""}
        ref={(input) => {
          // WebView2 can miss fractional steps with a very large negative min.
          input?.setCustomValidity(
            Number.isFinite(value) && !Number.isSafeInteger(value)
              ? "Enter a whole number within the supported sort order range."
              : "",
          );
        }}
        onChange={(event) => onChange(event.target.valueAsNumber)}
      />
    </label>
  );
}
