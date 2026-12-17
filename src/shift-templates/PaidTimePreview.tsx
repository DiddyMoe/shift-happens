import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { magnetStyle } from "../lib/magnetColor";
import { previewShiftTimeAuthoritative } from "../lib/shiftTemplates";
import { previewShiftTime, type ShiftTimeCalculation } from "../lib/shiftTime";
import { ClockSegments } from "./ClockSegments";
import { useAnnouncement } from "../lib/announce";

const sameCalculation = (a: ShiftTimeCalculation, b: ShiftTimeCalculation) =>
  a.elapsed_minutes === b.elapsed_minutes &&
  a.unpaid_lunch_minutes === b.unpaid_lunch_minutes &&
  a.paid_minutes === b.paid_minutes &&
  a.overnight === b.overnight;

/**
 * Paid time for the entered clock times, paired with a compact 24-hour bar.
 * A quick local result shows at once; the app's own calculation replaces it
 * after a short pause in typing.
 */
export function PaidTimePreview({
  start,
  end,
  colorHex,
  savedPaidMinutes,
}: {
  start: string;
  end: string;
  colorHex?: string | null | undefined;
  /** The saved template's paid time, shown when the entered times differ. */
  savedPaidMinutes: number | null;
}) {
  const local = previewShiftTime(start, end);
  const { currentData, loading, error } = useCommandQuery(
    local.ok ? JSON.stringify([start, end]) : null,
    () => previewShiftTimeAuthoritative(start, end),
    200,
  );
  // A time error replaces the live preview below, so read it from here.
  useAnnouncement(local.ok ? "" : local.error.message);
  if (!local.ok)
    return (
      <div className="panel-quiet tpl-preview">
        <p className="notice notice-error">{local.error.message}</p>
      </div>
    );
  const calculation = currentData ?? local.value;
  const progress = loading
    ? "Calculating…"
    : currentData && !sameCalculation(currentData, local.value)
      ? "Updated to the saved calculation."
      : null;
  return (
    <div className="panel-quiet tpl-preview" role="status">
      <div className="tpl-calc">
        <p className="tpl-calc-paid display">
          {formatHours(calculation.paid_minutes)} paid
        </p>
        <p className="tpl-calc-detail">
          Elapsed {formatHours(calculation.elapsed_minutes)} · unpaid lunch{" "}
          {formatHours(calculation.unpaid_lunch_minutes)}
          {calculation.overnight && " · ends the next day"}
        </p>
        <div className="tpl-mini-clock" aria-hidden="true">
          <div className="tpl-clock-axis">
            <span>00</span>
            <span>06</span>
            <span>12</span>
            <span>18</span>
            <span>24</span>
          </div>
          <div className="tpl-clock-track" style={magnetStyle(colorHex)}>
            <ClockSegments start={start} end={end} />
          </div>
        </div>
        {progress && <p className="fine-print">{progress}</p>}
        {savedPaidMinutes !== null &&
          savedPaidMinutes !== calculation.paid_minutes && (
            <p className="fine-print">
              Saved template: {formatHours(savedPaidMinutes)} paid.
            </p>
          )}
      </div>
      {error && <p className="notice notice-error">{error}</p>}
    </div>
  );
}
