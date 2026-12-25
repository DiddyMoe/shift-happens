import { useState } from "react";
import { ModalDialog } from "./ModalDialog";
import { ThemeCard } from "./ThemeCard";
import { useCircadianSchedule } from "../lib/theme";
import {
  getThemeDefinition,
  THEME_CATEGORIES,
  THEMES,
  type ThemeCategory,
  type ThemePreference,
} from "../lib/themes";

type ThemeFilter = "all" | "light" | "dark" | "accessibility";

function fmtHour(hour: number) {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** The lighting presets and every theme, opened from the navigation or status rail. */
export function ThemeDialog({
  open,
  onClose,
  theme,
  circadianAuto,
  onToggleCircadianAuto,
  selectTheme,
  onCustomizeHours,
}: {
  open: boolean;
  onClose: () => void;
  theme: ThemePreference;
  circadianAuto: boolean;
  onToggleCircadianAuto: () => void;
  selectTheme: (theme: ThemePreference) => void;
  onCustomizeHours?: (() => void) | undefined;
}) {
  const [filter, setFilter] = useState<ThemeFilter>("all");
  const schedule = useCircadianSchedule();
  if (!open) return null;

  const activeDef = getThemeDefinition(theme);
  const categories = THEME_CATEGORIES.filter((cat: ThemeCategory) => {
    if (filter === "all") return true;
    if (filter === "accessibility") return cat === "Accessibility";
    if (filter === "light")
      return (
        cat === "Adaptive" ||
        cat === "Classic" ||
        cat === "Calm clinical & light" ||
        cat === "Accessibility"
      );
    return (
      cat === "Adaptive" ||
      cat === "Classic" ||
      cat === "Focused dark" ||
      cat === "Accessibility"
    );
  });

  return (
    <ModalDialog
      busy={false}
      onClose={onClose}
      className="dialog theme-modal"
      aria-labelledby="theme-title"
    >
      <div className="theme-modal-head">
        <div>
          <h2 id="theme-title">Lighting &amp; theme</h2>
          {circadianAuto && (
            <p className="fine-print">
              Auto shift lighting is active — currently showing{" "}
              <strong>{activeDef.name}</strong>.
            </p>
          )}
        </div>
        <div className="cluster">
          <div className="segmented" role="group" aria-label="Filter themes">
            {(
              [
                ["all", "All"],
                ["light", "Light"],
                ["dark", "Dark"],
                ["accessibility", "Accessibility"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Done
          </button>
        </div>
      </div>

      <div className="theme-modal-lighting">
        <div className="theme-modal-lighting-copy">
          <strong>Shift lighting schedule</strong>
          <span className="fine-print">
            Automatic switching ({fmtHour(schedule.dayHour)} Day ·{" "}
            {fmtHour(schedule.duskHour)} Dusk · {fmtHour(schedule.nightHour)}{" "}
            Night). Choose any fixed theme below, or pick Follow Windows to
            match Windows light and dark mode.
          </span>
        </div>
        <div className="cluster" style={{ gap: 8 }}>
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
              Auto schedule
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
          {onCustomizeHours && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={onCustomizeHours}
            >
              Customize hours…
            </button>
          )}
        </div>
      </div>

      <div className="theme-modal-sections">
        {categories.map((category) => {
          const group = THEMES.filter((def) => {
            if (def.category !== category) return false;
            if (filter === "light") return def.colorScheme !== "dark";
            if (filter === "dark") return def.colorScheme !== "light";
            return true;
          });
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
    </ModalDialog>
  );
}
