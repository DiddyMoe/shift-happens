import { useEffect, useState } from "react";
import { onAppEvent } from "../lib/appEvents";
import type { Schedule } from "../lib/schedules";

/** Whether an open preview no longer matches the saved schedule. Each dialog
 * is keyed by schedule and revision. This marks an already-open document as
 * soon as a save lands, even while the board is still reloading. */
export function useScheduleChanged(
  schedule: Schedule,
  preview: { readonly revision: number } | null,
) {
  const [saved, setSaved] = useState(false);
  useEffect(
    () =>
      onAppEvent("operation", (event) => {
        if (
          event.status === "success" &&
          event.changesRecords &&
          event.id === schedule.id &&
          event.command !== "set_current_schedule"
        )
          setSaved(true);
      }),
    [schedule.id],
  );
  return saved || (preview !== null && preview.revision !== schedule.revision);
}
