import { useEffect, useRef } from "react";

/**
 * Shows the returned dialog as a native modal while the component is
 * mounted. Unmounting closes it and returns focus to the element that had it
 * before, if that element is still on the page.
 *
 * When the dialog contains an explicit `[autofocus]` field, focus stays there.
 * Otherwise focus moves to the dialog container (`tabIndex={-1}`) so opening a
 * modal never paints an accidental focus ring on `<summary>`, top-right `Close`,
 * or a destructive confirmation button.
 */
export function useModalDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const modal = dialog.current;
    if (modal) {
      modal.showModal();
      if (!modal.querySelector("[autofocus]")) {
        modal.focus({ preventScroll: true });
      }
    }
    return () => {
      modal?.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  return dialog;
}
