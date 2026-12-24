import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours, hoursText } from "../lib/duration";
import {
  LUNCH_THRESHOLD_MINUTES,
  UNPAID_LUNCH_MINUTES,
  previewShiftTime,
  type ShiftTimeCalculation,
} from "../lib/shiftTime";
import { previewShiftTimeAuthoritative } from "../lib/shiftTemplates";
import type { ShiftTimes } from "./shiftDraft";

export const breakRule = `Shifts of ${hoursText(LUNCH_THRESHOLD_MINUTES)} hours or more include a ${formatHours(UNPAID_LUNCH_MINUTES)} unpaid break. Shorter shifts have none.`;

/** Paid hours for times that aren't saved yet, or null while they can't be
 * used. The desktop's own answer replaces the immediate one. */
export function usePaidTime(times: ShiftTimes): ShiftTimeCalculation | null {
  const { start_time, end_time } = times;
  const local = previewShiftTime(start_time, end_time);
  const { currentData } = useCommandQuery(
    local.ok ? JSON.stringify([start_time, end_time]) : null,
    () => previewShiftTimeAuthoritative(start_time, end_time),
    200,
  );
  return local.ok ? (currentData ?? local.value) : null;
}

export const paidText = (time: ShiftTimeCalculation) =>
  `${formatHours(time.paid_minutes)} paid${
    time.unpaid_lunch_minutes > 0
      ? ` + ${formatHours(time.unpaid_lunch_minutes)} unpaid break`
      : ", no break"
  }`;
