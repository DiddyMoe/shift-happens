import { useEffect, useState } from "react";
import type { EditFeedback } from "./useAssignmentEdits";

/** Long enough to read a short message twice. Longer ones stay longer. */
const SHORTEST_MS = 8000;
const PER_LETTER_MS = 90;

/**
 * What the last edit did, in one sentence, with Undo beside it. It goes away
 * by itself, but not while it is pointed at or focused, and an error stays
 * until it is dismissed. The workspace announces the message.
 */
export function ResultBar({
  feedback,
  then,
  busy,
  canUndo,
  hidden = false,
  inSheet = false,
  onUndo,
  onReload,
  onTimeout,
  onDismiss,
}: {
  feedback: EditFeedback;
  /** What the tool in use does next, while it is still in use. */
  then?: string | undefined;
  busy: boolean;
  canUndo: boolean;
  /** Another panel shows the message now. */
  hidden?: boolean;
  /** Inside the sheet that covers the board in a narrow window. */
  inSheet?: boolean;
  onUndo: (steps: number) => void;
  onReload: () => void;
  onTimeout: () => void;
  onDismiss: () => void;
}) {
  const { message, failed, stale, undoSteps = 0 } = feedback;
  const [held, setHeld] = useState(false);
  // A removed element fires no mouseleave or blur.
  if (hidden && held) setHeld(false);
  useEffect(() => {
    if (failed || held) return;
    const timer = window.setTimeout(
      onTimeout,
      Math.max(
        SHORTEST_MS,
        (message.length + (then?.length ?? 0)) * PER_LETTER_MS,
      ),
    );
    return () => window.clearTimeout(timer);
    // Each message counts its own time, also when the text is the same.
  }, [feedback, failed, message, then, held, onTimeout]);
  if (hidden) return null;
  return (
    <div
      className={`result-bar ws-result-bar${failed ? " is-error" : ""}${inSheet ? " in-sheet" : ""}`}
      onMouseEnter={() => setHeld(true)}
      // Keyboard focus holds it too, so a tabbed-to button cannot vanish.
      onMouseLeave={(e) =>
        setHeld(e.currentTarget.querySelector(":focus-visible") !== null)
      }
      onFocus={(e) => {
        if (e.target.matches(":focus-visible")) setHeld(true);
      }}
      onBlur={(e) => {
        if (
          !e.currentTarget.contains(e.relatedTarget) &&
          !e.currentTarget.matches(":hover")
        )
          setHeld(false);
      }}
    >
      <span className="ws-result-text">
        {message}
        {then && ` ${then}`}
      </span>
      {undoSteps > 0 && canUndo && (
        <button
          type="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onUndo(undoSteps);
          }}
        >
          {undoSteps > 1 ? (
            `Undo all ${undoSteps}`
          ) : (
            <>
              Undo <kbd>Ctrl+Z</kbd>
            </>
          )}
        </button>
      )}
      {failed && stale && (
        <button
          type="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onReload();
          }}
        >
          Reload schedule
        </button>
      )}
      <button
        type="button"
        className="ws-result-close"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={onDismiss}
      >
        ✕
      </button>
    </div>
  );
}
