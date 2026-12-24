import type { TimeOfDay } from "./employees";

/** The order the three always appear in. */
export const TIMES_OF_DAY = [
  "day",
  "evening",
  "night",
] as const satisfies readonly TimeOfDay[];

export const timeOfDayTitle: Record<TimeOfDay, string> = {
  day: "Day",
  evening: "Evening",
  night: "Night",
};

/** A shift flagged as a night counts as one whatever its category says. */
export function timeOfDayOf(shift: {
  readonly shift_night_snapshot: boolean;
  readonly shift_category_snapshot: TimeOfDay;
}): TimeOfDay {
  return shift.shift_night_snapshot ? "night" : shift.shift_category_snapshot;
}

/** Sets the card's fill, ink and edge. See `.tod-*` in kit.css. */
export const timeOfDayClass: Record<TimeOfDay, string> = {
  day: "tod-day",
  evening: "tod-evening",
  night: "tod-night",
};
