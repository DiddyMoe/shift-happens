import { useSyncExternalStore } from "react";
import { emitAppEvent, onAppEvent } from "./appEvents";
import { readPreference, writePreference } from "./preferences";
import {
  getThemeDefinition,
  isThemePreference,
  type ThemePreference,
} from "./themes";

// The saved theme lives in the database, which loads after the first paint.
// Remembering the last one locally lets that first paint use it too.
const KEY = "shifthappens.theme";
const DOCK_WIDTH_KEY = "shifthappens.inspectorWidth";
const DENSITY_KEY = "shifthappens.boardDensity";

/** Pending theme picked on FirstLaunch before the database existed. */
export const PENDING_FIRST_LAUNCH_THEME_KEY =
  "shifthappens.pendingFirstLaunchTheme";

/** "true" while Auto shift lighting picks the theme by the time of day. */
export const CIRCADIAN_AUTO_KEY = "shifthappens.circadianAuto";
const CIRCADIAN_SCHEDULE_KEY = "shifthappens.circadianSchedule";

export interface CircadianSchedule {
  readonly dayHour: number;
  readonly duskHour: number;
  readonly nightHour: number;
  readonly dayTheme: ThemePreference;
  readonly duskTheme: ThemePreference;
  readonly nightTheme: ThemePreference;
}

export const DEFAULT_CIRCADIAN_SCHEDULE: CircadianSchedule = {
  dayHour: 7,
  duskHour: 17,
  nightHour: 20,
  dayTheme: "clinical-calm",
  duskTheme: "paper-sepia",
  nightTheme: "dark",
};

function validTheme(
  candidate: unknown,
  fallback: ThemePreference,
): ThemePreference {
  return typeof candidate === "string" &&
    candidate !== "system" &&
    isThemePreference(candidate)
    ? candidate
    : fallback;
}

function clampSchedule(input: Partial<CircadianSchedule>): CircadianSchedule {
  const day = Math.max(4, Math.min(11, Math.round(input.dayHour ?? 7)));
  const dusk = Math.max(
    day + 4,
    Math.min(20, Math.round(input.duskHour ?? 17)),
  );
  const night = Math.max(
    dusk + 1,
    Math.min(23, Math.round(input.nightHour ?? 20)),
  );
  return {
    dayHour: day,
    duskHour: dusk,
    nightHour: night,
    dayTheme: validTheme(input.dayTheme, DEFAULT_CIRCADIAN_SCHEDULE.dayTheme),
    duskTheme: validTheme(
      input.duskTheme,
      DEFAULT_CIRCADIAN_SCHEDULE.duskTheme,
    ),
    nightTheme: validTheme(
      input.nightTheme,
      DEFAULT_CIRCADIAN_SCHEDULE.nightTheme,
    ),
  };
}

function readCircadianSchedule(): CircadianSchedule {
  try {
    const raw = readPreference(CIRCADIAN_SCHEDULE_KEY);
    if (!raw) return DEFAULT_CIRCADIAN_SCHEDULE;
    return clampSchedule(JSON.parse(raw) as Partial<CircadianSchedule>);
  } catch {
    return DEFAULT_CIRCADIAN_SCHEDULE;
  }
}

let cachedCircadianSchedule: CircadianSchedule = readCircadianSchedule();

export function getCircadianSchedule(): CircadianSchedule {
  return cachedCircadianSchedule;
}

export function setCircadianSchedule(next: CircadianSchedule) {
  cachedCircadianSchedule = clampSchedule(next);
  writePreference(
    CIRCADIAN_SCHEDULE_KEY,
    JSON.stringify(cachedCircadianSchedule),
  );
  emitAppEvent("circadian-schedule", cachedCircadianSchedule);
}

export function useCircadianSchedule(): CircadianSchedule {
  return useSyncExternalStore(
    (cb) => onAppEvent("circadian-schedule", cb),
    () => cachedCircadianSchedule,
  );
}

/** `fallback` applies until a database has supplied the saved theme. */
export function rememberedTheme(
  fallback: ThemePreference = "dark",
): ThemePreference {
  const value = readPreference(KEY);
  return isThemePreference(value) ? value : fallback;
}

export function rememberTheme(theme: ThemePreference) {
  writePreference(KEY, theme);
}

export function circadianThemeForNow(
  schedule: CircadianSchedule = cachedCircadianSchedule,
): ThemePreference {
  const hour = new Date().getHours();
  if (hour >= schedule.dayHour && hour < schedule.duskHour)
    return schedule.dayTheme;
  if (hour >= schedule.duskHour && hour < schedule.nightHour)
    return schedule.duskTheme;
  return schedule.nightTheme;
}

/** The theme to open with: the saved one, or the one for this time of day
 *  while Auto shift lighting is on. */
export function startingTheme(
  fallback: ThemePreference = "dark",
): ThemePreference {
  return readPreference(CIRCADIAN_AUTO_KEY) === "true"
    ? circadianThemeForNow()
    : rememberedTheme(fallback);
}

export function rememberedInspectorWidth(): number | null {
  const raw = readPreference(DOCK_WIDTH_KEY);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 280 && parsed <= 560
    ? Math.round(parsed)
    : null;
}

export function rememberInspectorWidth(width: number) {
  writePreference(DOCK_WIDTH_KEY, String(Math.round(width)));
}

/** Sets the page theme; "system" uses Windows' current light or dark mode. */
export function applyTheme(theme: ThemePreference) {
  const resolved =
    theme === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : theme;
  document.documentElement.dataset.theme = resolved;
  const scheme = getThemeDefinition(resolved).colorScheme;
  document.documentElement.dataset.colorScheme =
    scheme === "light" ? "light" : "dark";
}

/** Applies a theme and keeps "system" in step with Windows until stopped. */
export function followTheme(theme: ThemePreference): (() => void) | undefined {
  applyTheme(theme);
  if (theme !== "system") return;
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => applyTheme("system");
  query.addEventListener("change", apply);
  return () => query.removeEventListener("change", apply);
}

export type BoardDensity = "comfortable" | "compact";
export function rememberedBoardDensity(): BoardDensity {
  return readPreference(DENSITY_KEY) === "compact" ? "compact" : "comfortable";
}
export function rememberBoardDensity(density: BoardDensity) {
  writePreference(DENSITY_KEY, density);
}
