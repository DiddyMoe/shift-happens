import { onAppEvent } from "../lib/appEvents";
import { readPreference, writePreference } from "../lib/preferences";
import type { PeriodWeeks } from "../lib/periods";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  applyMultiWeekLayout,
  applyShiftCardStyle,
  rememberBoardDensity,
  rememberedBoardDensity,
  rememberedMultiWeekLayout,
  rememberedShiftCardStyle,
  type BoardDensity,
  type MultiWeekLayout,
  type ShiftCardStyle,
} from "../lib/theme";

export type BoardView = "employees" | "positions" | "handoff" | "fairness";
export type BoardHorizon = "1w" | "2w" | "4w" | "6w";
export type BoardQuickFilter = "all" | "open" | "issues";

const horizonWeeks = {
  "1w": 1,
  "2w": 2,
  "4w": 4,
  "6w": 6,
} as const satisfies Record<BoardHorizon, PeriodWeeks>;

function usePreference<T extends string | boolean>(
  key: string,
  parse: (value: string | null) => T,
) {
  const [value, setValue] = useState(() => parse(readPreference(key)));
  const save = useCallback(
    (next: T) => {
      setValue(next);
      writePreference(key, typeof next === "string" ? next : next ? "1" : "0");
    },
    [key],
  );
  return [value, save, setValue] as const;
}

/** The same object until a preference changes, so the memoized board can skip
 * renders that do not concern it. */
export function useBoardPreferences(opensShift: boolean) {
  const [view, setView, showView] = usePreference<BoardView>(
    "shifthappens.boardView",
    (value) =>
      value === "positions" ||
      value === "handoff" ||
      (value === "fairness" && !opensShift)
        ? value
        : "employees",
  );
  // Fairness has no shifts in it. The next visit starts there again.
  const showShifts = useCallback(
    () => showView((shown) => (shown === "fairness" ? "employees" : shown)),
    [showView],
  );
  const [horizon, setHorizon] = usePreference<BoardHorizon>(
    "shifthappens.boardHorizon",
    (value) =>
      value === "1w" || value === "4w" || value === "6w" ? value : "2w",
  );
  const [showOverlay, setShowOverlay] = usePreference(
    "shifthappens.showAvailabilityOverlay",
    (value) => value === "1",
  );
  const [fatigueLens, setFatigueLens] = usePreference(
    "shifthappens.fatigueLens",
    (value) => value === "1",
  );
  // Legend starts hidden to reclaim vertical board space; toggleable in Display ▾.
  const [showLegend, setShowLegend] = usePreference(
    "shifthappens.showBoardLegend",
    (value) => value === "1",
  );
  // The new layout's bottom row counts the whole day, or each time of day.
  const [fillByTime, setFillByTime] = usePreference(
    "shifthappens.boardFilledByTime",
    (value) => value === "1",
  );
  // Set from the board's toolbar or, in the new layout, from the "⋯" menu
  // outside the board. They last until the workspace closes.
  const [quickFilter, setQuickFilter] = useState<BoardQuickFilter>("all");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [density, showDensity] = useState(rememberedBoardDensity);
  const [cardStyle, showCardStyle] = useState(rememberedShiftCardStyle);
  const [multiWeekLayout, showMultiWeekLayout] = useState(
    rememberedMultiWeekLayout,
  );

  useEffect(() => {
    const offCards = onAppEvent("shift-cards", showCardStyle);
    const offLayout = onAppEvent("multi-week-layout", showMultiWeekLayout);
    return () => {
      offCards();
      offLayout();
    };
  }, []);

  const setWeeks = useCallback(
    (weeks: PeriodWeeks) => setHorizon(`${weeks}w`),
    [setHorizon],
  );
  const setDensity = useCallback((next: BoardDensity) => {
    showDensity(next);
    rememberBoardDensity(next);
  }, []);
  const setCardStyle = useCallback((next: ShiftCardStyle) => {
    showCardStyle(next);
    applyShiftCardStyle(next);
  }, []);
  const setMultiWeekLayout = useCallback((next: MultiWeekLayout) => {
    showMultiWeekLayout(next);
    applyMultiWeekLayout(next);
  }, []);

  return useMemo(
    () => ({
      view,
      setView,
      showShifts,
      horizon,
      setHorizon,
      weeks: horizonWeeks[horizon],
      setWeeks,
      quickFilter,
      setQuickFilter,
      hideEmpty,
      setHideEmpty,
      fillByTime,
      setFillByTime,
      showOverlay,
      setShowOverlay,
      fatigueLens,
      setFatigueLens,
      showLegend,
      setShowLegend,
      density,
      setDensity,
      cardStyle,
      setCardStyle,
      multiWeekLayout,
      setMultiWeekLayout,
    }),
    [
      view,
      setView,
      showShifts,
      horizon,
      setHorizon,
      setWeeks,
      quickFilter,
      setQuickFilter,
      hideEmpty,
      setHideEmpty,
      fillByTime,
      setFillByTime,
      showOverlay,
      setShowOverlay,
      fatigueLens,
      setFatigueLens,
      showLegend,
      setShowLegend,
      density,
      setDensity,
      cardStyle,
      setCardStyle,
      multiWeekLayout,
      setMultiWeekLayout,
    ],
  );
}
