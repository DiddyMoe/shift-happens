import { useState, type Dispatch, type SetStateAction } from "react";
import { rangeText } from "../inbox/words";
import type { AssignmentIndex } from "../lib/board";
import {
  archiveEntry,
  getEntry,
  updatePto,
  saveEntry,
  type PtoData,
  type PtoEntry,
} from "../lib/availabilityPto";
import { readCommandResult } from "../lib/ipc";
import { errorText, mutationFeedback } from "../lib/recordFeedback";
import type { HistoryState } from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import type {
  EditFeedback,
  useAssignmentEdits,
} from "../schedule/useAssignmentEdits";
import type { RunOperation } from "../schedule/useWorkspaceOperation";
import { isMoved, movesOf, sameRequest } from "./outcome";
import type { Book } from "./parse";
import type { Action } from "./resolve";
import { wholeDaysOff, type ChangeCheck } from "./useChangeCheck";

type Moves = ReturnType<typeof movesOf>;
type Edits = Pick<
  ReturnType<typeof useAssignmentEdits>,
  "editFor" | "batchEdit" | "performSwap" | "undoSteps"
>;
export interface OpenPlan {
  readonly schedule: Schedule;
  readonly history: HistoryState;
  readonly policy: SchedulingPolicy;
  readonly roster: AssignmentIndex;
}
/** What leaving does to the shift's holder is not in the field's sentence. */
const UNSAID = "source_employee_minimum_shortfall_worsened";

/** Time off is a record of its own, which the board's Undo cannot reach. */
interface SavedTimeOff {
  readonly row: PtoEntry;
  /** It was a request, and becomes one again when it is taken back. */
  readonly wasRequest: boolean;
  readonly name: string;
  readonly days: string;
  /** How many shifts it opened, and the schedule's revision since then. */
  readonly steps: number;
  readonly revision: number | null;
  readonly isBack: boolean;
}

export const backText = ({ name, days, wasRequest }: SavedTimeOff) =>
  wasRequest
    ? `${name}’s request for ${days} waits in the Inbox again.`
    : `${name}’s time off is taken back.`;

/**
 * Saves a typed change with the same commands as the rest of the board. The
 * text stays in the field until the change is in the schedule, so a refused
 * one can be corrected.
 */
export function useSaving({
  plan: { schedule, roster },
  busy,
  runOperation,
  setFeedback,
  edits: { editFor, batchEdit, performSwap, undoSteps },
  onSaved,
}: {
  plan: OpenPlan;
  busy: boolean;
  runOperation: RunOperation;
  setFeedback: Dispatch<SetStateAction<EditFeedback | null>>;
  edits: Edits;
  /** Empties the field for the next change, if it still says the same. */
  onSaved: (text: string) => void;
}) {
  const [sent, setSent] = useState<{
    readonly text: string;
    readonly moves: Moves;
    readonly revision: number;
    /** These shifts open because of the time off saved just before. */
    readonly isOff: boolean;
  } | null>(null);
  const [timeOff, setTimeOff] = useState<SavedTimeOff | null>(null);
  /** Text whose time off was saved while more could have been typed. */
  const [savedText, setSavedText] = useState<string | null>(null);
  if (savedText !== null) {
    setSavedText(null);
    onSaved(savedText);
  }
  if (
    sent &&
    schedule.revision !== sent.revision &&
    sent.moves.every(([id, to]) => isMoved(roster.get(id), to))
  ) {
    setSent(null);
    if (sent.isOff)
      setTimeOff((saved) => saved && { ...saved, revision: schedule.revision });
    else {
      setTimeOff(null);
      onSaved(sent.text);
    }
  }
  const send = (text: string, moves: Moves, isOff = false) =>
    setSent({ text, moves, revision: schedule.revision, isOff });

  /** Runs one time off command. Returns the saved entry. */
  async function saveRow(work: () => ReturnType<typeof saveEntry>) {
    const saved: { row?: PtoEntry } = {};
    await runOperation(async (isCurrent) => {
      setFeedback(null);
      try {
        const result = await work();
        if (!isCurrent()) return;
        mutationFeedback(
          result,
          (row) => {
            if (!("entry_type" in row)) saved.row = row;
          },
          setFeedback,
          null,
        );
      } catch (error) {
        if (isCurrent())
          setFeedback({
            message: errorText(error),
            stale: false,
            failed: true,
          });
      }
    });
    return saved.row;
  }

  async function addTimeOff(
    action: Extract<Action, { kind: "off" }>,
    check: ChangeCheck,
    book: Book,
    text: string,
  ) {
    if (!check.timeOff) return;
    const { opens } = check.timeOff;
    const data = wholeDaysOff(action.id, action);
    const request = sameRequest(check.timeOff, action);
    const row = await saveRow(async () => {
      if (!request) return saveEntry(null, data);
      // The list leaves the notes out, and saving without them clears them.
      const { notes } = readCommandResult(await getEntry(request));
      return updatePto(request, { ...data, notes });
    });
    if (!row) return;
    const days = rangeText(action.first, action.last);
    const name = book.person(action.id).label;
    setTimeOff({
      row,
      wasRequest: request !== null,
      name,
      days,
      steps: opens.length,
      revision: null,
      isBack: false,
    });
    setSavedText(text);
    if (opens.length > 0) {
      send(text, movesOf(action, check), true);
      // The rules refuse to put them back while the time off stands.
      batchEdit(opens, "open", false);
    } else
      setFeedback({
        message: `${name} is off ${days}.`,
        stale: false,
        failed: false,
      });
  }

  async function takeBack() {
    if (!timeOff || busy) return;
    const { row, wasRequest, steps, revision } = timeOff;
    const asked: PtoData = {
      ...wholeDaysOff(row.employee_id, {
        first: row.start_date,
        last: row.end_date,
      }),
      notes: row.notes,
      status: "requested",
    };
    const gone = await saveRow(() =>
      wasRequest ? updatePto(row, asked) : archiveEntry(row),
    );
    if (!gone) return;
    setTimeOff({ ...timeOff, isBack: true });
    // Only while the opened shifts are still the last thing that changed.
    if (steps > 0 && revision === schedule.revision) undoSteps(steps);
    else
      setFeedback({
        message: `${backText(timeOff)}${steps > 0 ? " The shifts stay as they are now." : ""}`,
        stale: false,
        failed: false,
      });
  }

  function save(action: Action, check: ChangeCheck, book: Book, text: string) {
    switch (action.kind) {
      case "assign":
        send(text, movesOf(action, check));
        editFor(
          action.row,
          { kind: "assign", employee_id: action.id },
          false,
          check.person?.candidate.warnings.flatMap(({ code, warning_id }) =>
            code === UNSAID ? [] : warning_id,
          ) ?? [],
        );
        return;
      case "open": {
        const { rows } = action;
        send(text, movesOf(action, check));
        if (rows.length === 1) editFor(rows[0]!, { kind: "open" });
        else batchEdit(rows, "open");
        return;
      }
      case "swap":
        send(text, movesOf(action, check));
        performSwap(
          action.first,
          action.second,
          check.swap?.flatMap(({ candidate }) =>
            candidate.warnings.map(({ code }) => code),
          ) ?? [],
        );
        return;
      case "off":
        void addTimeOff(action, check, book, text);
        return;
      default:
    }
  }

  return {
    save,
    /** The typed text changed, so it is no longer the one being saved, nor
     * the one that failed. Shifts that open after time off still count. */
    forget: () => {
      setSent((saving) => (saving?.isOff ? saving : null));
      setFeedback((shown) => (shown?.failed && !shown.stale ? null : shown));
    },
    timeOff,
    /** Taking it back puts the opened shifts back too. */
    withShifts: timeOff !== null && timeOff.revision === schedule.revision,
    takeBack: () => void takeBack(),
  };
}
