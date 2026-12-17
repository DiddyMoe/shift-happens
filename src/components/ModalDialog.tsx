import type { KeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { useModalDialog } from "../hooks/useModalDialog";
import { trapDialogFocus } from "../lib/dialogFocus";

type DialogName =
  | { "aria-label": string; "aria-labelledby"?: never }
  | { "aria-labelledby": string; "aria-label"?: never };

/** A dialog whose lifetime follows its owner. Only the owner can dismiss it,
 * so Escape and outside clicks honor the same draft and write guards. */
export function ModalDialog({
  busy,
  onClose,
  onKeyDown,
  className = "dialog",
  closedby = "any",
  portal = false,
  isolateKeys = false,
  children,
  ...name
}: DialogName & {
  busy: boolean;
  onClose: () => void;
  onKeyDown?: ((event: KeyboardEvent<HTMLDialogElement>) => void) | undefined;
  className?: string;
  closedby?: "any" | "closerequest";
  portal?: boolean;
  isolateKeys?: boolean;
  children: ReactNode;
}) {
  const dialog = useModalDialog();
  const content = (
    <dialog
      {...name}
      tabIndex={-1}
      closedby={closedby}
      ref={dialog}
      className={className}
      onKeyDown={(event) => {
        if (isolateKeys) event.stopPropagation();
        trapDialogFocus(event);
        onKeyDown?.(event);
      }}
      onCancel={(event) => {
        // React bubbles a nested confirmation's cancel event to its owner.
        event.stopPropagation();
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      {children}
    </dialog>
  );
  return portal ? createPortal(content, document.body) : content;
}
