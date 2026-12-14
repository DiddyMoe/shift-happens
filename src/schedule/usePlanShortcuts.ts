import { useEffect, useEffectEvent } from "react";

/** Window shortcuts for the open plan. Grid navigation stays with the board. */
export function usePlanShortcuts({
  canDismiss,
  closeInspector,
  print,
  undo,
  redo,
}: {
  canDismiss: boolean;
  closeInspector: () => void;
  print: () => void;
  undo: () => void;
  redo: () => void;
}) {
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      canDismiss &&
      !event.defaultPrevented &&
      !document.querySelector("dialog[open],:popover-open")
    ) {
      event.preventDefault();
      closeInspector();
      return;
    }
    if (
      event.altKey ||
      event.metaKey ||
      !event.ctrlKey ||
      event.defaultPrevented ||
      event.repeat ||
      document.querySelector("dialog[open]")
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "p" && !event.shiftKey) {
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
