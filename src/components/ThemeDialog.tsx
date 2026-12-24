import type { RefObject } from "react";
import { ThemeCard } from "./ThemeCard";
import { trapDialogFocus } from "../lib/dialogFocus";
import { THEME_CATEGORIES, THEMES, type ThemePreference } from "../lib/themes";

/** The lighting presets and every theme, opened from the navigation. */
export function ThemeDialog({
  dialogRef,
  theme,
  circadianAuto,
  onToggleCircadianAuto,
  selectTheme,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  theme: ThemePreference;
  circadianAuto: boolean;
  onToggleCircadianAuto: () => void;
  selectTheme: (theme: ThemePreference) => void;
}) {
  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      className="dialog theme-modal"
      aria-labelledby="theme-title"
      onKeyDown={trapDialogFocus}
    >
      <div className="theme-modal-head">
        <h2 id="theme-title">Lighting &amp; theme</h2>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => dialogRef.current?.close()}
        >
          Done
        </button>
      </div>
      <div className="theme-modal-lighting">
        <div className="theme-modal-lighting-copy">
          <strong>Shift lighting preset</strong>
          <span className="fine-print">
            Auto switches by time of day (07:00 Day · 17:00 Dusk · 20:00 Night).
          </span>
        </div>
        <div
          className="segmented"
          role="group"
          aria-label="Shift lighting quick switch"
        >
          <button
            type="button"
            aria-pressed={circadianAuto}
            onClick={onToggleCircadianAuto}
          >
            Auto
          </button>
          <button
            type="button"
            aria-pressed={!circadianAuto && theme === "clinical-calm"}
            onClick={() => selectTheme("clinical-calm")}
          >
            Day
          </button>
          <button
            type="button"
            aria-pressed={!circadianAuto && theme === "paper-sepia"}
            onClick={() => selectTheme("paper-sepia")}
          >
            Dusk
          </button>
          <button
            type="button"
            aria-pressed={!circadianAuto && theme === "dark"}
            onClick={() => selectTheme("dark")}
          >
            Night
          </button>
        </div>
      </div>
      <div className="theme-modal-sections">
        {THEME_CATEGORIES.map((category) => {
          const group = THEMES.filter((def) => def.category === category);
          if (!group.length) return null;
          return (
            <section key={category} className="theme-modal-section">
              <h3 className="theme-modal-cat">{category}</h3>
              <div className="theme-modal-grid">
                {group.map((def) => (
                  <ThemeCard
                    key={def.id}
                    theme={def}
                    selected={theme === def.id}
                    onSelect={selectTheme}
                    showActive
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </dialog>
  );
}
