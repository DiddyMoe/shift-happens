import { useLayoutEffect, useState } from "react";

// A modal and the page behind it may both have edits. Read the list on
// navigation or window close so typing never rerenders the application shell.
const drafts = new Map<symbol, string>();

// A WebView reload bypasses both in-app navigation and native window close.
function guardReload(event: BeforeUnloadEvent) {
  event.preventDefault();
}

export function useWindowDraft(dirty: boolean, subject: string) {
  useLayoutEffect(() => {
    if (!dirty) return;
    const key = Symbol();
    if (!drafts.size) window.addEventListener("beforeunload", guardReload);
    drafts.set(key, subject);
    return () => {
      drafts.delete(key);
      if (!drafts.size) window.removeEventListener("beforeunload", guardReload);
    };
  }, [dirty, subject]);
}

export function pendingDrafts() {
  return [...new Set(drafts.values())].join(", ");
}

/** Guard the dialog's own dismissal as well as closing the desktop window. */
export function useDialogDraft(
  dirty: boolean,
  subject: string,
  onClose: () => void,
) {
  useWindowDraft(dirty, subject);
  const [confirming, setConfirming] = useState(false);
  return {
    requestClose: () => (dirty ? setConfirming(true) : onClose()),
    confirmation: confirming
      ? {
          subject,
          onCancel: () => setConfirming(false),
          onDiscard: () => {
            setConfirming(false);
            onClose();
          },
        }
      : null,
  };
}
