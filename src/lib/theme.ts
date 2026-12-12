import { isThemePreference, type ThemePreference } from "./themes";

// The saved theme lives in the database, which loads after the first paint.
// Remembering the last one locally lets that first paint use it too.
const KEY = "shifthappens.theme";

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
