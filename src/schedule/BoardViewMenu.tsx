import type { ReactNode } from "react";
import type { useBoardPreferences } from "./useBoardPreferences";

function Check({
  checked,
  onChange,
  sub,
  children,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  sub?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className="board-view-check">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {children}
        {sub && <span className="board-view-check-sub">{sub}</span>}
      </span>
    </label>
  );
}

const shownShifts = [
  ["all", "All shifts"],
  ["open", "Open"],
  ["issues", "Flagged"],
] as const;

/** The board's view options in the new layout's "⋯" menu. The classic layout
 * has them in `BoardToolbar`. Shows nothing on Handoff and Fairness. */
export function BoardViewMenu({
  preferences,
  stamping,
  onToggleStamps,
}: {
  preferences: ReturnType<typeof useBoardPreferences>;
  stamping: boolean;
  onToggleStamps: (() => void) | undefined;
}) {
  const { view } = preferences;
  const staff = view === "employees";
  if (!staff && view !== "positions") return null;
  return (
    <div className="board-view-options" role="group" aria-label="Board view">
      <span className="menu-group-label">Board view</span>
      <div className="segmented" role="group" aria-label="Shifts shown">
        {shownShifts.map(([value, text]) => (
          <button
            key={value}
            type="button"
            aria-pressed={preferences.quickFilter === value}
            onClick={() => preferences.setQuickFilter(value)}
          >
            {text}
          </button>
        ))}
      </div>
      {onToggleStamps && (
        <Check
          checked={stamping}
          onChange={onToggleStamps}
          sub="Pick up an open shift and place it with one click"
        >
          Stamp open shifts <kbd>B</kbd>
        </Check>
      )}
      <Check
        checked={preferences.hideEmpty}
        onChange={preferences.setHideEmpty}
      >
        Hide rows with no shifts
      </Check>
      {staff && (
        <>
          <Check
            checked={preferences.showOverlay}
            onChange={preferences.setShowOverlay}
          >
            Show days people can or prefer to work
          </Check>
          <Check
            checked={preferences.fatigueLens}
            onChange={preferences.setFatigueLens}
            sub="Short rest and long runs of work days"
          >
            Highlight fatigue risks
          </Check>
        </>
      )}
      <Check
        checked={preferences.fillByTime}
        onChange={preferences.setFillByTime}
      >
        Count day, evening and night apart
      </Check>
      <Check
        checked={preferences.density === "compact"}
        onChange={(on) =>
          preferences.setDensity(on ? "compact" : "comfortable")
        }
      >
        Compact rows
      </Check>
      <Check
        checked={preferences.showLegend}
        onChange={preferences.setShowLegend}
      >
        Show legend
      </Check>
    </div>
  );
}
