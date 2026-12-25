import { useEffect, useRef } from "react";
import { usePendingSaveAction } from "../hooks/useWindowDraft";
import { announce, useAnnouncement } from "../lib/announce";
import { focusNearestHeading } from "../lib/focusNearestHeading";

/**
 * Floating zero-layout-shift unsaved-changes bar for master-detail forms.
 * Renders docked cleanly above the bottom status rail so fields never jump
 * downward on the first keystroke, wires Ctrl+S / Cmd+S to save, and registers
 * the save handler so WindowCloseGuard can offer "Save and close".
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

  usePendingSaveAction(dirty && !saveDisabled, dirty && busy, () => {
    const btn = saveRef.current;
    if (btn && btn.checkVisibility()) btn.click();
  });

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
    <div className="dirty-bar" role="region" aria-label="Unsaved changes">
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
