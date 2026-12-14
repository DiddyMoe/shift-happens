import { onAppEvent } from "../lib/appEvents";
import { useEffect, useEffectEvent } from "react";

/** Calls `onChange` when a change started on another screen is saved, so this
 * screen can reload what it shows. Changes made here are handled locally; one
 * started here before this screen opened (you left and came back) counts as
 * another screen's, because the screen that started it is gone. */
export function useOtherScreenChanges(onChange: () => void) {
  const changed = useEffectEvent(onChange);
  useEffect(() => {
    const opened = performance.now();
    return onAppEvent(
      "operation",
      ({ changesRecords, origin, started, status }) => {
        if (
          changesRecords &&
          status === "success" &&
          (origin !== window.location.hash || started < opened)
        )
          changed();
      },
    );
  }, []);
}
