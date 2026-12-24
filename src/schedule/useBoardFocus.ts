import { useMemo, useState } from "react";
import type { BoardFocus } from "./boardFocus";

const none: ReadonlySet<string> = new Set();

/**
 * What the open plan's board shows on top of the shifts. A tool sets
 * `boardFocus` while it is open and sets it back to null when it closes. The
 * shifts the last edit changed stay outlined with or without a tool. All of it
 * starts empty for each schedule, because the workspace mounts again.
 */
export function useBoardFocus() {
  const [boardFocus, setBoardFocus] = useState<BoardFocus | null>(null);
  /** Assignment ids the last edit changed. */
  const [changed, setChanged] = useState(none);
  // A new object redraws the board, so it is made only when something in it is.
  const focus = useMemo<BoardFocus | null>(() => {
    if (changed.size === 0) return boardFocus;
    return boardFocus
      ? { ...boardFocus, changed: boardFocus.changed ?? changed }
      : { source: "edit", changed };
  }, [boardFocus, changed]);
  return {
    /** Hand this one to the board. */
    focus,
    boardFocus,
    setBoardFocus,
    hasChanged: changed.size > 0,
    markChanged: setChanged,
    clearChanged: () => setChanged(none),
  };
}
