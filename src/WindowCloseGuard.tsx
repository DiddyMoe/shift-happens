import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { DirtySwitchDialog } from "./RecordControls";
import {
  useDraftSave,
  pendingDrafts,
  usePendingDrafts,
} from "./hooks/useWindowDraft";
import { useAnnouncement } from "./lib/announce";

/** Mounted while the window waits for an answer. */
function ClosePrompt({
  busy,
  error,
  onSaved,
  onDiscard,
  onCancel,
}: {
  busy: boolean;
  error: string;
  onSaved: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  const subject = usePendingDrafts(onSaved);
  const draft = useDraftSave();
  return subject ? (
    <DirtySwitchDialog
      subject={subject}
      busy={busy || draft.saving}
      closingWindow
      error={error || draft.error}
      onSaveAndContinue={draft.save}
      onDiscard={onDiscard}
      onCancel={onCancel}
    />
  ) : null;
}

/** One listener for the native title bar and Alt+F4. The restore command
 * restarts the process directly and never needs to bypass a form guard. */
export function WindowCloseGuard() {
  const [prompting, setPrompting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The close dialog reads its own error.
  useAnnouncement(prompting ? "" : error, "assertive");
  useEffect(() => {
    if (!isTauri()) return;
    const listener = getCurrentWindow().onCloseRequested((event) => {
      if (!pendingDrafts()) return;
      event.preventDefault();
      setError("");
      setPrompting(true);
    });
    void listener.catch(() =>
      setError(
        "Window close protection is unavailable. Save edits before closing.",
      ),
    );
    return () => {
      void listener.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, []);

  async function closeWindow() {
    if (busy) return;
    setBusy(true);
    try {
      await getCurrentWindow().destroy();
    } catch {
      setBusy(false);
      setError(
        pendingDrafts()
          ? "Could not close the window. Your edits are still open."
          : "Could not close the window. Try again.",
      );
    }
  }

  return prompting ? (
    <ClosePrompt
      busy={busy}
      error={error}
      onSaved={() => {
        setPrompting(false);
        void closeWindow();
      }}
      onDiscard={() => void closeWindow()}
      onCancel={() => {
        setPrompting(false);
        setError("");
      }}
    />
  ) : error ? (
    <div className="notice notice-error window-close-error">
      <span>{error}</span>
      <button
        type="button"
        className="btn btn-sm btn-quiet"
        onClick={() => {
          // This notice is outside the page, so no heading is near it.
          document.querySelector("main")?.focus({ preventScroll: true });
          setError("");
        }}
      >
        Dismiss
      </button>
    </div>
  ) : null;
}
