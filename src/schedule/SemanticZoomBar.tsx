import { useMemo } from "react";
import { formatHours } from "../lib/duration";
import type { PeriodWeeks } from "../lib/periods";
import { scheduleHours, type SchedulingPolicy } from "../lib/schedulingPolicy";
import type { AssignmentIndex } from "../lib/board";
import type { BoardLens, BoardPreferences } from "./useBoardPreferences";

const STAFF_LENSES: readonly (readonly [BoardLens, string, string])[] = [
  ["shifts", "Shifts", "Standard day, evening, and night shift cards"],
  [
    "fatigue",
    "Fatigue",
    "Highlight short rest, Day-to-Night flips, and 14-day recovery scores",
  ],
  [
    "coverage",
    "Coverage",
    "Expand Day, Evening, and Night coverage bands and spotlight open gaps",
  ],
  [
    "hours",
    "Hours & OT",
    "Show total hours, nights, weekends, and overtime balance across staff",
  ],
  [
    "preferences",
    "Prefs",
    "Overlay staff availability, preferred days, and time-off requests",
  ],
];

const POSITION_LENSES: readonly (readonly [BoardLens, string, string])[] = [
  ["shifts", "Shifts", "Standard day, evening, and night shift cards"],
  [
    "coverage",
    "Coverage",
    "Expand Day, Evening, and Night coverage bands and spotlight open gaps",
  ],
];

/**
 * Compact unified Lens & Telemetry cluster embedded inside the WeekStrip bar.
 * Replaces both the stacked 44px SemanticZoomBar and the redundant bottom Lens
 * Dock, reclaiming ~115px of staff rows while keeping one authoritative lens
 * switcher (auto-scoped on Positions view) and direct telemetry shortcuts.
 */
export function BoardLensTelemetry({
  scheduleStart,
  scheduleEnd,
  roster,
  policy,
  preferences,
  effectiveLens,
  weeks,
  todayInRange,
  benchOpen,
  historyOpen,
  historyCount,
  onToday,
  onOpenHours,
  onToggleBench,
  onToggleHistory,
  onOpenTypeIt,
}: {
  scheduleStart: string;
  scheduleEnd: string;
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  preferences: BoardPreferences;
  effectiveLens: BoardLens;
  weeks: PeriodWeeks;
  todayInRange: boolean;
  benchOpen: boolean;
  historyOpen: boolean;
  historyCount: number;
  onToday: () => void;
  onOpenHours: () => void;
  onToggleBench?: (() => void) | undefined;
  onToggleHistory?: (() => void) | undefined;
  onOpenTypeIt?: (() => void) | undefined;
}) {
  const totalOtMinutes = useMemo(() => {
    let ot = 0;
    for (const row of scheduleHours(
      roster,
      policy,
      scheduleStart,
      scheduleEnd,
    )) {
      ot += row.overtimeMinutes;
    }
    return ot;
  }, [roster, policy, scheduleStart, scheduleEnd]);

  const lenses =
    preferences.view === "positions" ? POSITION_LENSES : STAFF_LENSES;

  const activeChips: {
    key: string;
    label: string;
    clear: () => void;
  }[] = [];
  if (preferences.quickFilter === "open") {
    activeChips.push({
      key: "open",
      label: "Open only",
      clear: () => preferences.setQuickFilter("all"),
    });
  } else if (preferences.quickFilter === "issues") {
    activeChips.push({
      key: "issues",
      label: "Flagged only",
      clear: () => preferences.setQuickFilter("all"),
    });
  }
  if (preferences.hideEmpty) {
    activeChips.push({
      key: "empty",
      label: "Empty hidden",
      clear: () => preferences.setHideEmpty(false),
    });
  }
  if (preferences.showOverlay && preferences.view === "employees") {
    activeChips.push({
      key: "avail",
      label: "Availability",
      clear: () => preferences.setShowOverlay(false),
    });
  }
  if (preferences.fillByTime) {
    activeChips.push({
      key: "bands",
      label: "Time bands",
      clear: () => preferences.setFillByTime(false),
    });
  }

  return (
    <div
      className="sb-week-controls"
      role="region"
      aria-label="Board lens and tools"
    >
      <div className="sb-lens-dock" role="group" aria-label="Board visual lens">
        {lenses.map(([id, text, tip]) => (
          <button
            key={id}
            type="button"
            className="sb-lens-pill"
            aria-pressed={effectiveLens === id}
            title={tip}
            onClick={() => preferences.setBoardLens(id)}
          >
            {text}
          </button>
        ))}
      </div>

      <div className="sb-ribbon-actions">
        {todayInRange && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={onToday}
            title="Jump to today"
          >
            Today
          </button>
        )}
        {weeks > 1 && (
          <button
            type="button"
            className={`btn btn-sm${preferences.focusContext ? " is-lens-on" : ""}`}
            aria-pressed={preferences.focusContext}
            title="Expand the focused week to full 1-week detail while keeping remaining weeks as compact rhythm columns"
            onClick={() =>
              preferences.setFocusContext(!preferences.focusContext)
            }
          >
            Focus+Context
          </button>
        )}
        {activeChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            className="sb-filter-chip"
            title={`Clear filter: ${chip.label}`}
            onClick={chip.clear}
          >
            {chip.label} <span aria-hidden="true">×</span>
          </button>
        ))}
        {totalOtMinutes > 0 && (
          <button
            type="button"
            className="sb-ot-chip"
            title="Inspect overtime drivers and straight-time headroom"
            onClick={onOpenHours}
          >
            {formatHours(totalOtMinutes)} OT ▾
          </button>
        )}
        {onToggleHistory && historyCount > 0 && (
          <button
            type="button"
            className={`btn btn-sm${historyOpen ? " is-lens-on" : ""}`}
            aria-pressed={historyOpen}
            title="Open visual edit history scrubber and checkpoints"
            onClick={onToggleHistory}
          >
            Timeline ({historyCount})
          </button>
        )}
        {onToggleBench && (
          <button
            type="button"
            className={`btn btn-sm${benchOpen ? " is-lens-on" : ""}`}
            aria-pressed={benchOpen}
            title="Show or hide free staff panel (F)"
            onClick={onToggleBench}
          >
            Bench <kbd>F</kbd>
          </button>
        )}
        {onOpenTypeIt && (
          <button
            type="button"
            className="btn btn-sm"
            title="Open natural-language change composer (Ctrl+K)"
            onClick={onOpenTypeIt}
          >
            Type <kbd>Ctrl+K</kbd>
          </button>
        )}
      </div>
    </div>
  );
}
