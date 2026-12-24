import { useEffect, useState, type ReactNode } from "react";

/** Long enough to read the sentence twice. The cards keep their own Undo. */
const SHOWN_MS = 12000;

/** What was just answered, with Undo. It goes away by itself, but not while
 * it is pointed at or focused. Give each answer its own key. */
export function AnswerBar({
  children,
  busy,
  onUndo,
  onClose,
}: {
  children: ReactNode;
  busy: boolean;
  /** Left out when several were answered together. */
  onUndo: (() => void) | null;
  onClose: (byHand: boolean) => void;
}) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => onClose(false), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [held, onClose]);
  return (
    <div
      className="result-bar off-answer"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={(event) =>
        setHeld(event.currentTarget.querySelector(":focus-visible") !== null)
      }
      onFocus={() => setHeld(true)}
      onBlur={(event) => {
        if (
          !event.currentTarget.contains(event.relatedTarget) &&
          !event.currentTarget.matches(":hover")
        )
          setHeld(false);
      }}
    >
      <span>{children}</span>
      {onUndo && (
        <button
          type="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onUndo();
          }}
        >
          Undo
        </button>
      )}
      <button
        type="button"
        className="off-answer-close"
        aria-label="Close this message"
        title="Close"
        onClick={() => onClose(true)}
      >
        ✕
      </button>
    </div>
  );
}
