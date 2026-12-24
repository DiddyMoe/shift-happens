import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";

// A modal and the page behind it may both have edits. Read the list on
// navigation or window close so typing never rerenders the application shell.
const drafts = new Map<symbol, string>();
// Only an open prompt listens. See usePendingDrafts.
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify() {
  for (const listener of listeners) listener();
}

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
    notify();
    return () => {
      drafts.delete(key);
      if (!drafts.size) window.removeEventListener("beforeunload", guardReload);
      notify();
    };
  }, [dirty, subject]);
}

export function pendingDrafts() {
  return [...new Set(drafts.values())].join(", ");
}

/**
 * The same list for a prompt that is open. Opening it takes focus out of a
 * shift note, which saves the note, so the edits can be gone a moment later.
 * `onSaved` then does what the prompt was holding back.
 */
export function usePendingDrafts(onSaved: () => void) {
  const subject = useSyncExternalStore(subscribe, pendingDrafts);
  const saved = useEffectEvent(onSaved);
  // Wait for the render. A draft whose subject changes leaves the list and
  // comes back within one commit.
  useEffect(() => {
    if (!subject) saved();
  }, [subject]);
  return subject;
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
