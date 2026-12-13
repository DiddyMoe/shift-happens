import { isThemePreference, type ThemePreference } from "./themes";

// The saved theme lives in the database, which loads after the first paint.
// Remembering the last one locally lets that first paint use it too.
const KEY = "shifthappens.theme";
const CARD_STYLE_KEY = "shifthappens.shiftCardStyle";

export type ShiftCardStyle = "tinted" | "solid";

export function rememberedTheme(): ThemePreference {
  try {
    const value = window.localStorage.getItem(KEY);
    if (isThemePreference(value)) return value;
  } catch {
    // Unavailable storage just means the default theme until settings load.
  }
  return "dark";
}

export function rememberTheme(theme: ThemePreference) {
  try {
    window.localStorage.setItem(KEY, theme);
  } catch {
    // Remembering is a convenience; the saved setting still applies.
  }
}

export function rememberedShiftCardStyle(): ShiftCardStyle {
  try {
    const value = window.localStorage.getItem(CARD_STYLE_KEY);
    if (value === "tinted" || value === "solid") return value;
  } catch {
    // Default to tinted left-accent cards.
  }
  return "tinted";
}

export function applyShiftCardStyle(style: ShiftCardStyle) {
  document.documentElement.dataset.shiftCards = style;
  try {
    window.localStorage.setItem(CARD_STYLE_KEY, style);
  } catch {
    // Preference still applies for the current session.
  }
  window.dispatchEvent(
    new CustomEvent("shifthappens:shift-cards", { detail: style }),
  );
}

/** Sets the page theme; "system" follows Windows' light or dark mode. */
export function applyTheme(theme: ThemePreference) {
  const resolved =
    theme === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : theme;
  document.documentElement.dataset.theme = resolved;
}

const DENSITY_KEY = "shifthappens.boardDensity";
export type BoardDensity = "comfortable" | "compact";
export function rememberedBoardDensity(): BoardDensity {
  try {
    if (window.localStorage.getItem(DENSITY_KEY) === "compact")
      return "compact";
  } catch {
    /* Storage is optional. */
  }
  return "comfortable";
}
export function rememberBoardDensity(density: BoardDensity) {
  try {
    window.localStorage.setItem(DENSITY_KEY, density);
  } catch {
    /* Keep the current board usable. */
  }
}
