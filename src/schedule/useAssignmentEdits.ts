import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { batchEditApplies } from "../lib/board";
import { describeError } from "../lib/errors";
import {
  unreachableResult,
  type AppError,
  type CommandResult,
} from "../lib/ipc";
import { errorText, type Feedback } from "../lib/recordFeedback";
import {
  addShift,
  assignPair,
  editAssignment,
  removeShift,
  replayAssignment,
  swapAssignments,
  type ActionRequest,
  type CallOffWindow,
  type AddShiftRequest,
  type EditorAction,
  type EditorOutcome,
  type Head,
  type HistoryState,
  type PairRequest,
  type RemovedShift,
  type ReplayRequest,
  type SwapRequest,
} from "../lib/scheduleEditor";
import { rememberChange, rememberRemoval } from "../lib/recentChanges";
import type { Assignment, Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import {
  changedIds,
  describeBatch,
  describeBlocked,
  describeEdit,
  describeShift,
  type PlanBefore,
  type SavedEdit,
} from "./editSentence";
import type { RunOperation, IsCurrent } from "./useWorkspaceOperation";

export type EditCommand =
  | {
      kind: "edit";
      /** Who had the shift before this edit. */
      previousId: string | null;
      request: Omit<ActionRequest, "acknowledged_warning_ids">;
    }
  | { kind: "swap"; request: Omit<SwapRequest, "acknowledged_warning_ids"> }
  | { kind: "pair"; request: Omit<PairRequest, "acknowledged_warning_ids"> }
  | {
      kind: "replay";
      request: Omit<ReplayRequest, "acknowledged_warning_ids">;
    }
  | { kind: "add"; request: Omit<AddShiftRequest, "acknowledged_warning_ids"> };
/** Undo cannot take an added shift back, so its warnings are asked about first. */
export type PendingAdd = Extract<EditCommand, { kind: "add" }> & {
  outcome: EditorOutcome;
};
/** An assignment, a swap or a move of two people with a warning that was not
 * shown before the click. */
export type PendingAssign = Extract<
  EditCommand,
  { kind: "edit" | "swap" | "pair" }
> & {
  outcome: EditorOutcome;
  /** The warnings to ask about: the ones that were not shown. */
  unseen: EditorOutcome["analysis"]["warnings"];
  /** Go to the next shift once it is saved. */
  advance: boolean;
};
/** A save that changes rows already on the board. */
export type RowEditCommand = Exclude<EditCommand, { kind: "add" }>;

export interface EditFeedback extends Feedback {
  /** What the tool in use does next. It is not part of what was saved. */
  then?: string;
  /** How many steps Undo takes back for what the message reports. */
  undoSteps?: number;
  /** The message is about a shift note, which saves by itself. */
  note?: boolean;
}

export function isNoteEdit(command: EditCommand) {
  return command.kind === "edit" && command.request.action.kind === "note";
}

// A second try repeats the exact request, including the original revisions.
function request(
  command: EditCommand,
  acknowledged_warning_ids: readonly string[] | null,
) {
  switch (command.kind) {
    case "edit":
      return editAssignment({ ...command.request, acknowledged_warning_ids });
    case "swap":
      return swapAssignments({ ...command.request, acknowledged_warning_ids });
    case "pair":
      return assignPair({ ...command.request, acknowledged_warning_ids });
    case "replay":
      return replayAssignment({ ...command.request, acknowledged_warning_ids });
    case "add":
      return addShift({ ...command.request, acknowledged_warning_ids });
  }
}

/** Every saved edit passes here, so the Inbox can show where work stopped. */
async function send(command: EditCommand, ids: readonly string[] | null) {
  const result = await request(command, ids);
  rememberChange(command, result);
  return result;
}

/** The warnings the user has not seen by id or by code. */
const unseenOf = (outcome: EditorOutcome, shown: readonly string[]) =>
  outcome.analysis.warnings.filter(
    (w) => !shown.includes(w.warning_id) && !shown.includes(w.code),
  );

/**
 * Saves an edit that Undo can take back. Its warnings are told afterwards, in
 * the result bar, so they are accepted here. They can change between two tries
 * when something else was saved in the meantime. With `shown`, the warnings
 * the user has seen, any other one is left to ask about.
 */
async function saveNow(
  command: RowEditCommand,
  shown: readonly string[] | null = null,
) {
  // Two people can have the same warning, and a repeated entry is refused.
  let result = await send(command, shown && [...new Set(shown)]);
  for (let tries = 0; tries < 3; tries++) {
    if (result.status !== "requires_confirmation") break;
    if (shown && unseenOf(result.data, shown).length > 0) break;
    const ids = result.data.analysis.warnings.map((w) => w.warning_id);
    result = await send(command, ids);
  }
  return result;
}

function replayOf(scheduleId: string, head: Head) {
  const { action: _action, summary: _summary, ...request } = head;
  void _action;
  void _summary;
  return { schedule_id: scheduleId, ...request };
}

const warningTexts = (result: CommandResult<unknown>) =>
  "warnings" in result ? (result.warnings ?? []).map((w) => w.message) : [];

export function useAssignmentEdits({
  plan,
  runOperation,
  setFeedback,
  onSaved,
  onChanged,
  onApplied,
  onChainSaved,
  onRemoved,
  onAdvance,
  onOutdated,
}: {
  /** The plan as it is on the board, before the next edit. */
  plan: (PlanBefore & { schedule: Schedule; history: HistoryState }) | null;
  runOperation: RunOperation;
  setFeedback: Dispatch<SetStateAction<EditFeedback | null>>;
  onSaved: (command: EditCommand, data: EditorOutcome) => void;
  /** The shifts the last edit changed, for their outline on the board. */
  onChanged: (ids: ReadonlySet<string>) => void;
  /**
   * Records one save of a chain without moving the selection. Selecting a
   * row starts a new operation, which would abandon the rest of the chain.
   */
  onApplied: (command: RowEditCommand, data: EditorOutcome) => void;
  /** Records the saves of a chain together, once it ends or stops. It is for
   * a page that draws them before they are saved. */
  onChainSaved?: (saved: readonly SavedEdit[]) => void;
  onRemoved: (data: RemovedShift) => void;
  onAdvance: (isCurrent: IsCurrent) => Promise<void>;
  onOutdated: () => void;
}) {
  const schedule = plan?.schedule;
  const [pending, setPending] = useState<PendingAdd | PendingAssign | null>(
    null,
  );
  const cancelPending = useCallback(() => setPending(null), []);
  // The shift whose note is being saved now.
  const savingNote = useRef<string | null>(null);
  const [noteSaving, setNoteSaving] = useState(false);
  // The text of each note that could not be saved, by shift. The message about
  // it can be put away while the note is still not saved.
  const [failedNotes, setFailedNotes] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  function markNote(command: EditCommand, isSaved: boolean) {
    if (command.kind !== "edit") return;
    const { assignment_id, action } = command.request;
    if (action.kind !== "note") return;
    setFailedNotes((previous) => {
      const next = new Map(previous);
      if (isSaved) next.delete(assignment_id);
      else next.set(assignment_id, action.notes ?? "");
      return next;
    });
  }

  function editError(error: AppError, command: EditCommand) {
    return error.code === "employee_ineligible" && plan
      ? describeBlocked(command, error.context.dependency_ids ?? [], plan)
      : describeError(error);
  }

  function outcome(
    result: CommandResult<EditorOutcome>,
    command: EditCommand,
    /** The warnings shown before it was saved, so another one asks. */
    shown: readonly string[] | null = null,
    advance = false,
  ) {
    switch (result.status) {
      case "success":
      case "no_change": {
        cancelPending();
        const made = result.status === "success" && plan;
        const saved: EditFeedback = {
          message: made
            ? [
                describeEdit(command, result.data, plan),
                ...("call_off" in command.request && command.request.call_off
                  ? [
                      "Sick time off is approved. Manage the absence in Time off.",
                    ]
                  : []),
                ...(command.kind === "add" && plan.history.undo
                  ? ["Changes before it can’t be undone any more."]
                  : []),
                ...warningTexts(result),
              ].join(" ")
            : "No changes were needed.",
          stale: false,
          failed: false,
          undoSteps:
            made &&
            command.kind !== "add" &&
            !(command.kind === "replay" && command.request.direction === "undo")
              ? 1
              : 0,
        };
        // A note that saves by itself must not hide why another edit failed.
        setFeedback((current) =>
          isNoteEdit(command) && current?.failed && !current.note
            ? current
            : saved,
        );
        if (made && !isNoteEdit(command)) onChanged(changedIds(result.data));
        onSaved(command, result.data);
        return;
      }
      case "canceled":
      case "requires_overwrite":
        cancelPending();
        setFeedback({
          message:
            result.status === "canceled"
              ? "Action canceled."
              : "Review the selected file before confirming replacement.",
          stale: false,
          failed: false,
        });
        return;
      case "requires_confirmation":
        if (command.kind === "add")
          setPending({ ...command, outcome: result.data });
        else if (shown && command.kind !== "replay")
          setPending({
            ...command,
            outcome: result.data,
            unseen: unseenOf(result.data, shown),
            advance,
          });
        else
          setFeedback({
            message:
              "Nothing was changed, because the schedule kept changing. Try again.",
            stale: true,
            failed: true,
            note: isNoteEdit(command),
          });
        return;
      case "stale_revision":
      case "blocked":
      case "validation_error":
      case "failure":
        cancelPending();
        setFeedback({
          message: editError(result.error, command),
          stale:
            result.status === "stale_revision" ||
            result.error.code === "history_stale",
          failed: true,
          note: isNoteEdit(command),
        });
        return;
      default:
        unreachableResult(result);
    }
  }

  function submit(
    command: EditCommand,
    advance = false,
    ids: readonly string[] | null = null,
  ) {
    return runOperation(async (isCurrent) => {
      if (command.kind === "edit" && isNoteEdit(command)) {
        savingNote.current = command.request.assignment_id;
        setNoteSaving(true);
      } else setFeedback(null);
      try {
        const result =
          command.kind === "add"
            ? await send(command, ids)
            : await saveNow(command, ids);
        markNote(
          command,
          result.status === "success" || result.status === "no_change",
        );
        if (!isCurrent()) {
          if (result.status === "success") onOutdated();
          return;
        }
        outcome(result, command, ids, advance);
        if (result.status === "success" && advance) await onAdvance(isCurrent);
      } catch (e) {
        markNote(command, false);
        if (isCurrent()) {
          cancelPending();
          setFeedback({
            message: errorText(e),
            stale: true,
            failed: true,
            note: isNoteEdit(command),
          });
        }
      } finally {
        savingNote.current = null;
        setNoteSaving(false);
      }
    });
  }

  /**
   * Saves one edit after another. Each is its own undo step. It stops at the
   * first one that fails and says how far it came.
   */
  function submitAll(
    total: number,
    /** The next edit, given what the one before it returned. */
    next: (index: number, last: EditorOutcome | null) => RowEditCommand | null,
    describe: (saved: readonly SavedEdit[]) => EditFeedback,
  ) {
    void runOperation(async (isCurrent) => {
      setFeedback(null);
      cancelPending();
      const saved: SavedEdit[] = [];
      function stopped(reason: string, stale: boolean) {
        const made = `Made ${saved.length} of ${plural(total, "change")}, then stopped.`;
        setFeedback({
          message: saved.length > 0 ? `${made} ${reason}`.trim() : reason,
          stale,
          failed: true,
        });
      }
      let last: EditorOutcome | null = null;
      try {
        for (let i = 0; i < total; i++) {
          const command = next(i, last);
          if (!command) break;
          const result = await saveNow(command);
          if (result.status === "success")
            saved.push({ command, outcome: result.data });
          if (!isCurrent()) {
            if (saved.length > 0) {
              onOutdated();
              stopped("", false);
            }
            return;
          }
          if (result.status !== "success" && result.status !== "no_change") {
            if ("error" in result)
              stopped(
                editError(result.error, command),
                result.status === "stale_revision" ||
                  result.error.code === "history_stale",
              );
            else outcome(result, command);
            return;
          }
          last = result.data;
          onApplied(command, result.data);
        }
        setFeedback(describe(saved));
      } catch (e) {
        if (isCurrent()) {
          if (saved.length > 0) onOutdated();
          setFeedback({ message: errorText(e), stale: true, failed: true });
        }
      } finally {
        if (saved.length > 0) {
          onChanged(new Set(saved.flatMap((s) => [...changedIds(s.outcome)])));
          // Also when it failed. The saves before that are on the server.
          if (isCurrent()) onChainSaved?.(saved);
        }
      }
    });
  }

  function editFor(
    targetRow: Assignment,
    action: EditorAction,
    advance = false,
    /** Ids of the warnings shown before the click. Any other one asks. */
    shown: readonly string[] | null = null,
    callOff?: CallOffWindow,
  ) {
    if (!schedule) return;
    void submit(
      {
        kind: "edit",
        previousId: targetRow.assigned_employee_id,
        request: {
          schedule_id: schedule.id,
          assignment_id: targetRow.id,
          call_off: callOff,
          expected_assignment_revision: targetRow.revision,
          expected_schedule_revision: schedule.revision,
          action,
        },
      },
      advance,
      shown,
    );
  }

  function performSwap(
    first: Assignment,
    second: Assignment,
    /** Codes of the warnings shown before the click. Any other one asks. */
    shown: readonly string[] | null = null,
  ) {
    if (!schedule || first.id === second.id) return;
    void submit(
      {
        kind: "swap",
        request: {
          schedule_id: schedule.id,
          first_assignment_id: first.id,
          second_assignment_id: second.id,
          expected_first_assignment_revision: first.revision,
          expected_second_assignment_revision: second.revision,
          expected_schedule_revision: schedule.revision,
        },
      },
      false,
      shown,
    );
  }

  function replay(head: Head | null) {
    if (head && schedule)
      void submit({ kind: "replay", request: replayOf(schedule.id, head) });
  }

  /** Takes back the last edits one by one, newest first. */
  function undoSteps(steps: number) {
    if (!plan) return;
    const { schedule, history } = plan;
    if (steps === 1) {
      replay(history.undo);
      return;
    }
    submitAll(
      steps,
      (_, last) => {
        const head = (last?.history ?? history).undo;
        return head && { kind: "replay", request: replayOf(schedule.id, head) };
      },
      (undone) => ({
        message: `${plural(undone.length, "change")} undone.`,
        stale: false,
        failed: false,
      }),
    );
  }

  /** Reapplies undone edits one by one, oldest redo first. */
  function redoSteps(steps: number) {
    if (!plan || steps <= 0) return;
    const { schedule, history } = plan;
    if (steps === 1) {
      replay(history.redo);
      return;
    }
    submitAll(
      steps,
      (_, last) => {
        const head = (last?.history ?? history).redo;
        return head && { kind: "replay", request: replayOf(schedule.id, head) };
      },
      (redone) => ({
        message: `${plural(redone.length, "change")} redone.`,
        stale: false,
        failed: false,
      }),
    );
  }

  function addFor(request: Omit<AddShiftRequest, "acknowledged_warning_ids">) {
    void submit({ kind: "add", request });
  }

  function remove(targetRow: Assignment) {
    if (!plan || !schedule) return;
    const what = describeShift(targetRow, plan);
    const request = {
      schedule_id: schedule.id,
      expected_schedule_revision: schedule.revision,
      assignment_id: targetRow.id,
      expected_assignment_revision: targetRow.revision,
    };
    void runOperation(async (isCurrent) => {
      setFeedback(null);
      cancelPending();
      try {
        const result = await removeShift(request);
        if (result.status === "success")
          rememberRemoval(targetRow, result.data.schedule);
        if (!isCurrent()) {
          if (result.status === "success") onOutdated();
          return;
        }
        if (result.status === "success") {
          setFeedback({
            message: [`${what} was removed.`, ...warningTexts(result)].join(
              " ",
            ),
            stale: false,
            failed: false,
          });
          onRemoved(result.data);
        } else
          setFeedback(
            "error" in result
              ? {
                  message: describeError(result.error),
                  stale: result.status === "stale_revision",
                  failed: true,
                }
              : {
                  message: "Reload this schedule before removing the shift.",
                  stale: true,
                  failed: true,
                },
          );
      } catch (e) {
        if (isCurrent())
          setFeedback({ message: errorText(e), stale: true, failed: true });
      }
    });
  }

  function confirm() {
    if (
      !pending ||
      pending.request.schedule_id !== schedule?.id ||
      pending.request.expected_schedule_revision !== schedule.revision
    )
      return;
    const ids = pending.outcome.analysis.warnings.map((w) => w.warning_id);
    void submit(pending, pending.kind !== "add" && pending.advance, ids);
  }

  function batchEdit(
    targets: readonly Assignment[],
    kind: "lock" | "unlock" | "open",
    /** False when something else has to be taken back first. */
    offersUndo = true,
  ) {
    if (!plan || !schedule || targets.length === 0) return;
    const eligible = targets.filter((row) => batchEditApplies(kind, row));
    if (eligible.length === 0) {
      setFeedback({
        message: "No selected shifts needed that change.",
        stale: false,
        failed: false,
      });
      return;
    }
    submitAll(
      eligible.length,
      (index, last) => {
        const row = eligible[index]!;
        return {
          kind: "edit",
          previousId: row.assigned_employee_id,
          request: {
            schedule_id: schedule.id,
            assignment_id: row.id,
            expected_assignment_revision: row.revision,
            expected_schedule_revision: (last?.schedule ?? schedule).revision,
            action: { kind },
          },
        };
      },
      (saved) => ({
        message:
          saved.length > 0
            ? describeBatch(kind === "open" ? "open" : `${kind}ed`, saved, plan)
            : "No changes were needed.",
        stale: false,
        failed: false,
        // Undo keeps a limited number of steps.
        undoSteps:
          offersUndo &&
          saved.length <= (saved.at(-1)?.outcome.history.undo_count ?? 0)
            ? saved.length
            : 0,
      }),
    );
  }

  // The server analyzes and saves both moves together, so the chain is never
  // half applied and one undo reverts it.
  function applyDominoChain(
    target: Assignment,
    empAId: string,
    shiftA: Assignment,
    empBId: string,
    /** Codes of the warnings shown before the click. Any other one asks. */
    shown: readonly string[] | null = null,
    callOff?: CallOffWindow,
  ) {
    if (!schedule || target.id === shiftA.id) return;
    void submit(
      {
        kind: "pair",
        request: {
          call_off: callOff,
          schedule_id: schedule.id,
          expected_schedule_revision: schedule.revision,
          first: {
            assignment_id: target.id,
            expected_assignment_revision: target.revision,
            employee_id: empAId,
          },
          second: {
            assignment_id: shiftA.id,
            expected_assignment_revision: shiftA.revision,
            employee_id: empBId,
          },
        },
      },
      false,
      shown,
    );
  }

  return {
    pending,
    cancelPending,
    isSavingNote: (id: string) => savingNote.current === id,
    /** The write in progress is a note saving by itself. */
    noteSaving,
    failedNotes,
    editFor,
    batchEdit,
    applyDominoChain,
    performSwap,
    replay,
    undoSteps,
    redoSteps,
    addFor,
    remove,
    confirm,
  };
}
