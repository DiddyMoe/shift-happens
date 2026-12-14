import { useCallback, useEffect, useState } from "react";
import type { Assignment } from "../lib/schedules";

export function useShiftNotes(
  scheduleId: string,
  pinSchedule: () => void,
  onDraftNotesChange: (scheduleId: string | null) => void,
) {
  // This workspace is keyed by schedule. Stepping away from a shift should
  // preserve its draft without writing it to the schedule.
  const [noteDrafts, setNoteDrafts] = useState(() => new Map<string, string>());
  const hasDraftNotes = noteDrafts.size > 0;
  useEffect(() => {
    onDraftNotesChange(hasDraftNotes ? scheduleId : null);
    return () => onDraftNotesChange(null);
  }, [hasDraftNotes, scheduleId, onDraftNotesChange]);
  function updateDraft(id: string, text?: string) {
    // The dashboard can refresh or change its default while a note is open.
    // Keep this keyed workspace mounted even if that refresh fails.
    if (text !== undefined && !hasDraftNotes) pinSchedule();
    setNoteDrafts((previous) => {
      const next = new Map(previous);
      if (text === undefined) next.delete(id);
      else next.set(id, text);
      return next;
    });
  }
  // Undo, redo or a reload can restore exactly what the manager typed.
  // Retire only drafts that now match the saved text.
  const reconcileNotes = useCallback(
    (rows: readonly Pick<Assignment, "id" | "notes">[]) => {
      setNoteDrafts((previous) => {
        if (!previous.size) return previous;
        let next = previous;
        for (const { id, notes } of rows) {
          if (previous.get(id) !== (notes ?? "")) continue;
          if (next === previous) next = new Map(previous);
          next.delete(id);
        }
        return next;
      });
    },
    [],
  );
  function discardNotes() {
    setNoteDrafts(new Map());
  }
  return {
    noteDrafts,
    hasDraftNotes,
    updateDraft,
    reconcileNotes,
    discardNotes,
  };
}
