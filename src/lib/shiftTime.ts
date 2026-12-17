import { localValueError, type LocalValueResult } from "./localValueResult";
import { localTimeMinutes, parseLocalTime } from "./localTime";

export interface ShiftTimeCalculation {
  readonly elapsed_minutes: number;
  readonly unpaid_lunch_minutes: number;
  readonly paid_minutes: number;
  readonly overnight: boolean;
}

/** Shifts at least this long include an unpaid lunch. */
export const LUNCH_THRESHOLD_MINUTES = 480;
/** The unpaid lunch deducted from those shifts. */
export const UNPAID_LUNCH_MINUTES = 30;

/** Immediate usability preview. Rust remains authoritative for previews and writes. */
export function previewShiftTime(
  start: string,
  end: string,
): LocalValueResult<ShiftTimeCalculation> {
  const a = parseLocalTime(start);
  if (!a.ok) return a;
  const b = parseLocalTime(end);
  if (!b.ok) return b;
  const difference = localTimeMinutes(b.value) - localTimeMinutes(a.value);
  if (difference === 0)
    return localValueError(
      "invalid_interval",
      "Start and end times must be different.",
    );
  const overnight = difference < 0;
  const elapsed_minutes = difference + (overnight ? 1440 : 0);
  const unpaid_lunch_minutes =
    elapsed_minutes >= LUNCH_THRESHOLD_MINUTES ? UNPAID_LUNCH_MINUTES : 0;
  return {
    ok: true,
    value: {
      elapsed_minutes,
      unpaid_lunch_minutes,
      paid_minutes: elapsed_minutes - unpaid_lunch_minutes,
      overnight,
    },
  };
}

function compactClockDigits(time: string): string {
  return time.replace(":", "").trim();
}

/** True when a shift name already includes its start and end clock (e.g. "Day 0645-1515" or "Day 06:45–15:15"). */
export function shiftNameHasClock(
  name: string,
  start: string,
  end: string,
): boolean {
  const sCompact = compactClockDigits(start);
  const eCompact = compactClockDigits(end);
  if (!sCompact || !eCompact) return false;
  const normalized = name.replace(/[:\s]/g, "").replace(/[–—]/g, "-");
  return normalized.includes(`${sCompact}-${eCompact}`);
}

/** Appends start–end clock only when the shift name does not already embed those hours. */
export function formatShiftWithClock(
  name: string,
  start: string,
  end: string,
): string {
  return shiftNameHasClock(name, start, end)
    ? name
    : `${name} (${start}–${end})`;
}
