import type { RailMode } from "./layout";
import type { CircadianSchedule } from "./theme";
import type { CommandResult } from "./ipc";

interface AppEvents {
  rail: RailMode;
  "circadian-schedule": CircadianSchedule;
  "dock-state": boolean;
  "setup-dirty": { key: string; dirty: boolean };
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
