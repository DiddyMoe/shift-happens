import { useEffect, useEffectEvent } from "react";

/** Window shortcuts for the open plan. Grid navigation stays with the board. */
export function usePlanShortcuts({
  canDismiss,
  closeInspector,
  clearResult,
  undoInSheet,
  print,
  undo,
  redo,
}: {
  canDismiss: boolean;
  closeInspector: () => void;
  /** Puts away what the last edit left on the screen, if anything. */
  clearResult: (() => void) | null;
  /** The open dialog is the shift sheet, where shifts are edited too. */
  undoInSheet: boolean;
  print: () => void;
  undo: () => void;
  redo: () => void;
}) {
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    const escape = canDismiss ? closeInspector : clearResult;
    if (
      event.key === "Escape" &&
      escape &&
      !event.defaultPrevented &&
      !document.querySelector("dialog[open],:popover-open")
    ) {
      event.preventDefault();
      escape();
      return;
    }
    const dialogs = document.querySelectorAll("dialog[open]").length;
    if (
      event.altKey ||
      event.metaKey ||
      !event.ctrlKey ||
      event.defaultPrevented ||
      event.repeat ||
      dialogs > (undoInSheet ? 1 : 0)
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "p" && !event.shiftKey && dialogs === 0) {
      event.preventDefault();
      print();
      return;
    }
    // Keep undo and redo local to the field being edited.
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.closest("input, textarea, select") !== null)
    )
      return;
    if (key === "z" && !event.shiftKey) {
      event.preventDefault();
      undo();
    } else if (key === "y" || (key === "z" && event.shiftKey)) {
      event.preventDefault();
      redo();
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}
