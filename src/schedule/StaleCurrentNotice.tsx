import { useAnnouncement } from "../lib/announce";
import { focusNearestHeading } from "../lib/focusNearestHeading";

const message =
  "The saved current schedule is missing or archived. Clear the saved selection, or open a schedule and choose More › Set as current.";

/** The saved current schedule points at a plan that is missing or archived.
 * Showing another plan never repairs it; only an explicit choice does. */
export function StaleCurrentNotice({
  busy,
  onClear,
}: {
  busy: boolean;
  onClear: () => void;
}) {
  // A warning found on load, not an interruption: read it politely once.
  useAnnouncement(message);
  return (
    <div className="notice notice-warn">
      <p>{message}</p>
      <button
        type="button"
        className="btn btn-sm"
        disabled={busy}
        onClick={(event) => {
          // The notice goes away once the selection is cleared.
          focusNearestHeading(event);
          onClear();
        }}
      >
        Clear saved selection
      </button>
    </div>
  );
}
