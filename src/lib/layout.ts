import { useSyncExternalStore } from "react";
import { emitAppEvent, onAppEvent } from "./appEvents";
import { readPreference, writePreference } from "./preferences";

/**
 * "new" is the icon rail with one toolbar row and cards colored by time of
 * day. "classic" keeps the full sidebar, the earlier board toolbar and the
 * card colors chosen for each shift.
 */
export type LayoutPreference = "new" | "classic";

const KEY = "shifthappens.layout";

export function rememberedLayout(): LayoutPreference {
  return readPreference(KEY) === "classic" ? "classic" : "new";
}

// Kept in memory too: storage can be blocked on a managed workstation.
let current = rememberedLayout();

export function applyLayout(layout: LayoutPreference) {
  current = layout;
  document.documentElement.dataset.layout = layout;
  writePreference(KEY, layout);
  emitAppEvent("layout", layout);
}

export function useLayoutPreference(): LayoutPreference {
  return useSyncExternalStore(
    (changed) => onAppEvent("layout", changed),
    () => current,
  );
}
