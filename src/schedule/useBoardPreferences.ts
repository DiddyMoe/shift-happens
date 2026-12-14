import { readPreference, writePreference } from "../lib/preferences";
import { useState } from "react";
import {
  applyShiftCardStyle,
  rememberBoardDensity,
  rememberedBoardDensity,
  rememberedShiftCardStyle,
  type BoardDensity,
  type ShiftCardStyle,
} from "../lib/theme";

export type BoardView = "employees" | "positions" | "handoff" | "fairness";
export type BoardHorizon = "1w" | "2w" | "4w";

function usePreference<T extends string | boolean>(
  key: string,
  parse: (value: string | null) => T,
) {
  const [value, setValue] = useState(() => parse(readPreference(key)));
  function save(next: T) {
    setValue(next);
    writePreference(key, typeof next === "string" ? next : next ? "1" : "0");
  }
  return [value, save] as const;
}

export function useBoardPreferences() {
  const [view, setView] = usePreference<BoardView>(
    "shifthappens.boardView",
    (value) =>
      value === "positions" || value === "handoff" || value === "fairness"
        ? value
        : "employees",
  );
  const [horizon, setHorizon] = usePreference<BoardHorizon>(
    "shifthappens.boardHorizon",
    (value) => (value === "1w" || value === "4w" ? value : "2w"),
  );
  const [showOverlay, setShowOverlay] = usePreference(
    "shifthappens.showAvailabilityOverlay",
    (value) => value === "1",
  );
  const [showLegend, setShowLegend] = usePreference(
    "shifthappens.showBoardLegend",
    (value) => value !== "0",
  );
  const [density, setDensity] = useState(rememberedBoardDensity);
  const [cardStyle, setCardStyle] = useState(rememberedShiftCardStyle);
  return {
    view,
    setView,
    horizon,
    setHorizon,
    showOverlay,
    setShowOverlay,
    showLegend,
    setShowLegend,
    density,
    setDensity(next: BoardDensity) {
      setDensity(next);
      rememberBoardDensity(next);
    },
    cardStyle,
    setCardStyle(next: ShiftCardStyle) {
      setCardStyle(next);
      applyShiftCardStyle(next);
    },
  };
}
