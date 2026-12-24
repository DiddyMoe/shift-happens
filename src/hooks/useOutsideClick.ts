import { useEffect, useEffectEvent, type RefObject } from "react";

/** Dismiss a non-modal panel without moving the clicked control on pointerdown. */
export function useOutsideClick(
  open: boolean,
  panel: RefObject<HTMLElement | null>,
  trigger: RefObject<HTMLElement | null>,
  dismiss: () => void,
) {
  const onDismiss = useEffectEvent(dismiss);
  useEffect(() => {
    if (!open) return;
    let startedOutside = false;
    function outside(event: MouseEvent) {
      const target = event.target;
      // The app sidebar re-lays out when the dock closes, which would move
      // a menu opened by the same click. The result bar belongs to the edit
      // made in the panel. Choosing weeks only moves the board beside it.
      return (
        target instanceof Element &&
        !panel.current?.contains(target) &&
        !trigger.current?.contains(target) &&
        !target.closest(
          "dialog, [popover], .sidebar, .result-bar, .week-tiles, .period-switch",
        )
      );
    }
    function press(event: PointerEvent) {
      startedOutside = outside(event);
    }
    function click(event: MouseEvent) {
      // Ignore selections dragged out of the panel and clicks in a nested dialog.
      if (startedOutside && outside(event)) onDismiss();
      startedOutside = false;
    }
    // Capture before a board button opens a different shift or stops propagation.
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("click", click, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("click", click, true);
    };
  }, [open, panel, trigger]);
}
