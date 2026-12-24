import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { AssignmentIndex } from "../lib/board";
import type { Assignment } from "../lib/schedules";
import { notesError } from "../lib/text";

export function useShiftNotes(pinSchedule: () => void) {
  // This workspace is keyed by schedule. Stepping away from a shift keeps its
  // draft here until useNotesAutosave has saved it.
  const [noteDrafts, setNoteDrafts] = useState(() => new Map<string, string>());
  const hasDraftNotes = noteDrafts.size > 0;
  function updateDraft(id: string, text?: string) {
    // The dashboard can refresh or change its default while a note is open.
    // Keep this keyed workspace mounted even if that refresh fails.
    if (text !== undefined && !hasDraftNotes) pinSchedule();
    setNoteDrafts((previous) => {
      const next = new Map(previous);
      // Keep the note typed last at the end, so it is also saved last.
      next.delete(id);
      if (text !== undefined) next.set(id, text);
      return next;
    });
  }
  // Undo, redo or a reload can restore exactly what the manager typed.
  // Retire only drafts that now match the saved text. Saving trims a note, so
  // spaces and new lines around it are not a difference.
  const reconcileNotes = useCallback(
    (rows: readonly Pick<Assignment, "id" | "notes">[]) => {
      setNoteDrafts((previous) => {
        if (!previous.size) return previous;
        let next = previous;
        for (const { id, notes } of rows) {
          const draft = previous.get(id);
          if (draft === undefined || draft.trim() !== (notes ?? "").trim())
            continue;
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

/**
 * Saves note drafts after 650ms without typing, also for a shift that is no
 * longer open. `leaveNote` handles focus leaving a shift's note.
 */
export function useNotesAutosave({
  noteDrafts,
  roster,
  paused,
  onSave,
}: {
  noteDrafts: ReadonlyMap<string, string>;
  roster: AssignmentIndex | undefined;
  /** Nothing can be saved now, for example while another save runs. */
  paused: boolean;
  onSave: (row: Assignment, text: string) => void;
}) {
  // The text last sent for each shift. A save that failed is not sent again
  // until the manager changes or leaves the note, or the schedule changes.
  const sent = useRef(new Map<string, string>());
  const [restarts, setRestarts] = useState(0);

  function unsaved(id: string) {
    const row = roster?.get(id);
    const text = noteDrafts.get(id);
    return !row || row.locked || text === undefined || notesError(text)
      ? null
      : { row, text };
  }
  function save({ row, text }: { row: Assignment; text: string }) {
    sent.current.set(row.id, text);
    onSave(row, text);
  }

  /** Saves the first note still waiting for that. False when none is. */
  function saveWaitingNote() {
    for (const id of noteDrafts.keys()) {
      const note = unsaved(id);
      if (!note || sent.current.get(id) === note.text) continue;
      save(note);
      return true;
    }
    return false;
  }

  const autosave = useEffectEvent(() => {
    // A save disables buttons and changes the shift's revision. Wait while a
    // button is pressed or something open still uses the current revision.
    if (
      document.querySelector(
        "button:active, .magnet.is-dragging, .sb-card.is-dragging, .board-ctx-menu, .board-floating-dock.is-swap, dialog[open]:not(.sheet), :popover-open",
      )
    )
      return;
    saveWaitingNote();
  });

  useEffect(() => {
    sent.current.clear();
  }, [roster]);
  useEffect(() => {
    if (paused || !noteDrafts.size) return;
    const timer = window.setInterval(() => autosave(), 650);
    return () => window.clearInterval(timer);
  }, [noteDrafts, roster, paused, restarts]);

  function leaveNote(id: string, to: EventTarget | null) {
    sent.current.delete(id);
    // Saving at once would disable the control being pressed before its click
    // arrives. Leave the note to the timer unless the manager is leaving.
    // Finalize, Print and Export need the note saved first. The result bar's
    // Undo belongs to its message, which a saved note would replace.
    if (
      to instanceof Element &&
      to.closest(
        ".ws-dock-shell, .ws-health-pill, .ws-history-group, .ws-top-status, .ws-top-history, .result-bar, dialog.sheet",
      ) &&
      !to.closest("a")
    ) {
      setRestarts((count) => count + 1);
      return;
    }
    const note = paused ? null : unsaved(id);
    if (note) save(note);
  }
  return { leaveNote, saveWaitingNote };
}
