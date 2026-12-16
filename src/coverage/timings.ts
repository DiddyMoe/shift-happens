import { isOvernightShift } from "../lib/positionsCoverage";
import type { ShiftTemplate } from "../lib/shiftTemplates";

/** Where an item's shift falls, relative to its operational day. */
export const timings = [
  { value: "0,0", start: 0, end: 0, label: "Same day" },
  { value: "0,1", start: 0, end: 1, label: "Ends next day" },
  { value: "1,1", start: 1, end: 1, label: "Starts next day" },
] as const;

export type Timing = (typeof timings)[number];

/** Overnight shifts can only span 0 → 1. A daytime shift keeps an explicit
 * next-day start, so switching between daytime shifts doesn't reset it. */
export function timingFor(shift: ShiftTemplate, previousStart = 0): Timing {
  if (isOvernightShift(shift)) return timings[1];
  return previousStart === 1 ? timings[2] : timings[0];
}
