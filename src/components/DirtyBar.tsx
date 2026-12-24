import { useEffect, useRef } from "react";
import { announce, useAnnouncement } from "../lib/announce";
import { focusNearestHeading } from "../lib/focusNearestHeading";

/**
 * Floating zero-layout-shift unsaved-changes bar for master-detail forms.
 * Renders fixed at the bottom center of the viewport so fields never jump
 * downward on the first keystroke, and wires Ctrl+S / Cmd+S to save.
 */
export function DirtyBar({
  dirty,
  busy = false,
  saveLabel = "Save changes",
  onSave,
  onDiscard,
  saveDisabled = false,
}: {
  dirty: boolean;
  busy?: boolean | undefined;
  saveLabel?: string | undefined;
  onSave?: (() => void) | undefined;
  onDiscard: () => void;
  saveDisabled?: boolean;
}) {
  const saveRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!dirty || busy || saveDisabled) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "s"
      ) {
        if (document.querySelector("dialog[open]")) return;
        // One press saves one form: skip a press another bar already took,
        // a held key's repeats, and a bar inside a hidden tab panel (the
        // Employees profile form stays mounted behind its other tabs).
        if (event.defaultPrevented) return;
        const save = saveRef.current;
        if (!save?.checkVisibility()) return;
        event.preventDefault();
        if (!event.repeat) save.click();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dirty, busy, saveDisabled]);
  useAnnouncement(dirty ? "Unsaved changes" : "");

  if (!dirty) return null;
  return (
    <div className="dirty-bar">
      <span className="dirty-bar-label">
        <span className="dirty-dot" aria-hidden="true" />
        Unsaved changes
      </span>
      <div className="cluster dirty-bar-actions">
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          disabled={busy}
          onClick={(event) => {
            // The bar goes away with the changes.
            focusNearestHeading(event);
            onDiscard();
            announce("Changes discarded.");
          }}
        >
          Discard
        </button>
        <button
          ref={saveRef}
          type={onSave ? "button" : "submit"}
          className="btn btn-sm btn-primary"
          disabled={saveDisabled}
          aria-disabled={busy || undefined}
          onClick={(event) => {
            // A native disabled button would lose keyboard focus, which a
            // failed save has to return to.
            if (busy) event.preventDefault();
            else onSave?.();
          }}
        >
          <span>{busy ? "Saving…" : saveLabel}</span>
          {!busy && <kbd className="dirty-bar-kbd">Ctrl+S</kbd>}
        </button>
      </div>
    </div>
  );
}
