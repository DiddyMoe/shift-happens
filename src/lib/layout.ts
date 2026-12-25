import { useSyncExternalStore } from "react";
import { emitAppEvent, onAppEvent } from "./appEvents";
import { readPreference, writePreference } from "./preferences";

/**
 * Adaptive navigation rail density for the unified Shift Happens shell:
 * - "icon": compact 76px vertical rail (default)
 * - "expanded": 212px labeled rail with shortcuts and theme readout
 * - "auto": hidden into a thin left edge strip that glides open on hover/focus
 */
export type RailMode = "icon" | "expanded" | "auto";

const RAIL_KEY = "shifthappens.railMode";
const LAST_SETUP_KEY = "shifthappens.lastSetupPath";
const DEFAULT_SETUP_PATH = "/shift-templates";

const VALID_MODES: readonly RailMode[] = ["icon", "expanded", "auto"];

export function rememberedRailMode(): RailMode {
  const saved = readPreference(RAIL_KEY);
  if (saved === "expanded" || saved === "auto" || saved === "icon") {
    return saved;
  }
  return "icon";
}

let currentRail: RailMode = rememberedRailMode();

export function applyRailMode(mode: RailMode) {
  currentRail = mode;
  document.documentElement.dataset.rail = mode;
  document.documentElement.dataset.layout = "unified";
  writePreference(RAIL_KEY, mode);
  emitAppEvent("rail", mode);
}

export function cycleRailMode(): RailMode {
  const idx = VALID_MODES.indexOf(currentRail);
  const next = VALID_MODES[(idx + 1) % VALID_MODES.length] ?? "icon";
  applyRailMode(next);
  return next;
}

export function useRailMode(): RailMode {
  return useSyncExternalStore(
    (changed) => onAppEvent("rail", changed),
    () => currentRail,
  );
}

let currentSetupPath: string =
  readPreference(LAST_SETUP_KEY) || DEFAULT_SETUP_PATH;

export function rememberLastSetupPath(pathWithSearch: string) {
  currentSetupPath = pathWithSearch || DEFAULT_SETUP_PATH;
  writePreference(LAST_SETUP_KEY, currentSetupPath);
}

export function lastSetupPath(): string {
  return currentSetupPath;
}
