import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { DirtySwitchDialog } from "./RecordControls";
import { pendingDrafts } from "./hooks/useWindowDraft";
import { useAnnouncement } from "./lib/announce";

/** One listener for the native title bar and Alt+F4. The restore command
 * restarts the process directly and never needs to bypass a form guard. */
export function WindowCloseGuard() {
  const [subject, setSubject] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The close dialog reads its own error.
  useAnnouncement(subject ? "" : error, "assertive");
  useEffect(() => {
    if (!isTauri()) return;
    const listener = getCurrentWindow().onCloseRequested((event) => {
      const edits = pendingDrafts();
      if (!edits) return;
      event.preventDefault();
      setSubject(edits);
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

  async function discard() {
    if (busy) return;
    setBusy(true);
    try {
      await getCurrentWindow().destroy();
    } catch {
      setBusy(false);
      setError("Could not close the window. Your edits are still open.");
    }
  }

  return subject ? (
    <DirtySwitchDialog
      subject={subject}
      busy={busy}
      closingWindow
      error={error}
      onDiscard={() => void discard()}
      onCancel={() => {
        setSubject("");
        setError("");
      }}
    />
  ) : error ? (
    <div className="notice notice-error window-close-error">
      <span>{error}</span>
      <button
        type="button"
        className="btn btn-sm btn-quiet"
        onClick={() => setError("")}
      >
        Dismiss
      </button>
    </div>
  ) : null;
}
