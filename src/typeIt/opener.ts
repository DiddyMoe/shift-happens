/**
 * Ctrl+K and "Find" belong to the app's shell, and the field they open belongs
 * to the schedule on screen. The schedule leaves its opener here while it is
 * there. Without one, the shell opens the quick jump.
 */
let opener: (() => void) | null = null;

export function registerTypeIt(open: () => void) {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}

/** False when no schedule can take it, or a dialog is in front of it. */
export function openTypeIt() {
  if (!opener || document.querySelector("dialog:modal")) return false;
  opener();
  return true;
}

/** What was typed, on its way to another schedule that has the day in it. */
let carried: { readonly scheduleId: string; readonly text: string } | null =
  null;

export function carryText(scheduleId: string, text: string) {
  carried = { scheduleId, text };
}
export const carriedText = (scheduleId: string) =>
  carried?.scheduleId === scheduleId ? carried.text : null;
export function dropCarried() {
  carried = null;
}
