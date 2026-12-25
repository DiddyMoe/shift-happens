import { readPreference, writePreference } from "../lib/preferences";
import type { PeriodWeeks } from "../lib/periods";
import { useCallback, useMemo, useState } from "react";
import {
  rememberBoardDensity,
  rememberedBoardDensity,
  type BoardDensity,
} from "../lib/theme";

export type BoardView = "employees" | "positions" | "handoff" | "fairness";
export type BoardHorizon = "1w" | "2w" | "4w" | "6w";
export type BoardQuickFilter = "all" | "open" | "issues";
export type BoardLens =
  "shifts" | "fatigue" | "coverage" | "hours" | "preferences";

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
 * renders that do not concern it. Keeps all 4 viewports: 1W, 2W, 4W, and 6W. */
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
  const [boardLens, setBoardLensRaw] = usePreference<BoardLens>(
    "shifthappens.boardLens",
    (value) =>
      value === "fatigue" ||
      value === "coverage" ||
      value === "hours" ||
      value === "preferences"
        ? value
        : "shifts",
  );
  const [focusContext, setFocusContext] = usePreference(
    "shifthappens.focusContext",
    (value) => value === "1",
  );
  const [showLegend, setShowLegend] = usePreference(
    "shifthappens.showBoardLegend",
    (value) => value === "1",
  );
  const [fillByTime, setFillByTime] = usePreference(
    "shifthappens.boardFilledByTime",
    (value) => value === "1",
  );
  const [quickFilter, setQuickFilter] = useState<BoardQuickFilter>("all");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [density, showDensity] = useState(rememberedBoardDensity);

  const fatigueLens = boardLens === "fatigue";
  const setFatigueLens = useCallback(
    (on: boolean) => setBoardLensRaw(on ? "fatigue" : "shifts"),
    [setBoardLensRaw],
  );
  // Coverage lens expands Day/Eve/Night bands transiently via effectiveBands
  // without mutating the user's persisted fillByTime preference.
  const setBoardLens = useCallback(
    (next: BoardLens) => {
      setBoardLensRaw(next);
    },
    [setBoardLensRaw],
  );

  const setWeeks = useCallback(
    (weeks: PeriodWeeks) => setHorizon(`${weeks}w`),
    [setHorizon],
  );
  const setDensity = useCallback((next: BoardDensity) => {
    showDensity(next);
    rememberBoardDensity(next);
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
      boardLens,
      setBoardLens,
      fatigueLens,
      setFatigueLens,
      focusContext,
      setFocusContext,
      showLegend,
      setShowLegend,
      density,
      setDensity,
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
      boardLens,
      setBoardLens,
      fatigueLens,
      setFatigueLens,
      focusContext,
      setFocusContext,
      showLegend,
      setShowLegend,
      density,
      setDensity,
    ],
  );
}

export type BoardPreferences = ReturnType<typeof useBoardPreferences>;
