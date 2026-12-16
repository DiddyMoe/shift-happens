import type { MultiWeekLayout, ShiftCardStyle } from "./theme";
import type { CommandResult } from "./ipc";

export interface ScheduleBadge {
  openShifts: number;
  errors: number;
}

interface AppEvents {
  "shift-cards": ShiftCardStyle;
  "multi-week-layout": MultiWeekLayout;
  "schedule-badge": ScheduleBadge;
  "dock-state": boolean;
  "data-changed": { keepFindings: boolean };
  operation: {
    command: string;
    changesRecords: boolean;
    origin: string;
    /** performance.now() when the change was sent. */
    started: number;
    status: CommandResult<unknown>["status"];
    id: string | null;
    message: string | null;
  };
}

export function emitAppEvent<K extends keyof AppEvents>(
  name: K,
  detail: AppEvents[K],
) {
  window.dispatchEvent(new CustomEvent("shifthappens:" + name, { detail }));
}

export function onAppEvent<K extends keyof AppEvents>(
  name: K,
  receive: (detail: AppEvents[K]) => void,
) {
  const eventName = "shifthappens:" + name;
  const listener = (event: Event) =>
    receive((event as CustomEvent<AppEvents[K]>).detail);
  window.addEventListener(eventName, listener);
  return () => window.removeEventListener(eventName, listener);
}
