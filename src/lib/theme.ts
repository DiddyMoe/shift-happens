import { emitAppEvent } from "./appEvents";
import { readPreference, writePreference } from "./preferences";
import {
  getThemeDefinition,
  isThemePreference,
  type ThemePreference,
} from "./themes";

// The saved theme lives in the database, which loads after the first paint.
// Remembering the last one locally lets that first paint use it too.
const KEY = "shifthappens.theme";
const CARD_STYLE_KEY = "shifthappens.shiftCardStyle";
const MULTI_WEEK_KEY = "shifthappens.multiWeekLayout";
const DOCK_WIDTH_KEY = "shifthappens.inspectorWidth";

export type ShiftCardStyle = "tinted" | "solid";
export type MultiWeekLayout = "grid" | "overview" | "focus";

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

/** "true" while Auto shift lighting picks the theme by the time of day. */
export const CIRCADIAN_AUTO_KEY = "shifthappens.circadianAuto";

export function circadianThemeForNow(): ThemePreference {
  const hour = new Date().getHours();
  if (hour >= 7 && hour < 17) return "clinical-calm";
  if (hour >= 17 && hour < 20) return "paper-sepia";
  return "dark";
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

export function rememberedShiftCardStyle(): ShiftCardStyle {
  return readPreference(CARD_STYLE_KEY) === "solid" ? "solid" : "tinted";
}

export function applyShiftCardStyle(style: ShiftCardStyle) {
  document.documentElement.dataset.shiftCards = style;
  writePreference(CARD_STYLE_KEY, style);
  emitAppEvent("shift-cards", style);
}

export function rememberedMultiWeekLayout(): MultiWeekLayout {
  const saved = readPreference(MULTI_WEEK_KEY);
  if (saved === "overview" || saved === "focus") return saved;
  return "grid";
}

export function applyMultiWeekLayout(layout: MultiWeekLayout) {
  writePreference(MULTI_WEEK_KEY, layout);
  emitAppEvent("multi-week-layout", layout);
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

const DENSITY_KEY = "shifthappens.boardDensity";
export type BoardDensity = "comfortable" | "compact";
export function rememberedBoardDensity(): BoardDensity {
  return readPreference(DENSITY_KEY) === "compact" ? "compact" : "comfortable";
}
export function rememberBoardDensity(density: BoardDensity) {
  writePreference(DENSITY_KEY, density);
}
