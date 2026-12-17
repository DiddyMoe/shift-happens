import { useCallback, useState } from "react";
import { batchEditApplies } from "../lib/board";
import { editorFindingLabels } from "../lib/editorText";
import { describeError } from "../lib/errors";
import { displayLocalDate } from "../lib/localDate";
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
  type AddShiftRequest,
  type EditorAction,
  type EditorOutcome,
  type Head,
  type PairRequest,
  type RemovedShift,
  type ReplayRequest,
  type SwapRequest,
} from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import type { RunOperation, IsCurrent } from "./useWorkspaceOperation";

export type EditCommand =
  | { kind: "edit"; request: Omit<ActionRequest, "acknowledged_warning_ids"> }
  | { kind: "swap"; request: Omit<SwapRequest, "acknowledged_warning_ids"> }
  | {
      kind: "pair";
      request: Omit<PairRequest, "acknowledged_warning_ids">;
      /** Shown when the pair is saved, including after confirmation. */
      message: string;
    }
  | {
      kind: "replay";
      request: Omit<ReplayRequest, "acknowledged_warning_ids">;
    }
  | { kind: "add"; request: Omit<AddShiftRequest, "acknowledged_warning_ids"> };
type Pending = EditCommand & { outcome: EditorOutcome; advance: boolean };
/** A save that changes rows already on the board. */
export type RowEditCommand = Exclude<EditCommand, { kind: "add" }>;
type StepCommand = Extract<EditCommand, { kind: "edit" }>;

function countShifts(count: number) {
  return `${count} ${count === 1 ? "shift" : "shifts"}`;
}

function editError(error: AppError) {
  if (error.code !== "employee_ineligible") return describeError(error);
  // Both legs of a swap can report the same blocker.
  const reasons = Array.from(
    new Set(error.context.dependency_ids),
    (code) => editorFindingLabels[code] ?? code.replaceAll("_", " "),
  );
  return [error.message, ...reasons.map((reason) => reason + ".")].join(" ");
}

// Confirmation replays the exact request, including the original revisions.
function send(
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

export function useAssignmentEdits({
  schedule,
  runOperation,
  setFeedback,
  onSaved,
  onApplied,
  onRemoved,
  onAdvance,
  onOutdated,
}: {
  schedule: Schedule | undefined;
  runOperation: RunOperation;
  setFeedback: (feedback: Feedback | null) => void;
  onSaved: (command: EditCommand, data: EditorOutcome) => void;
  /**
   * Records one save of a chain without moving the selection. Selecting a
   * row starts a new operation, which would abandon the rest of the chain.
   */
  onApplied: (command: RowEditCommand, data: EditorOutcome) => void;
  onRemoved: (data: RemovedShift) => void;
  onAdvance: (isCurrent: IsCurrent) => Promise<void>;
  onOutdated: () => void;
}) {
  const [pending, setPending] = useState<Pending | null>(null);
  const cancelPending = useCallback(() => setPending(null), []);

  function outcome(
    result: CommandResult<EditorOutcome>,
    command: EditCommand,
    advance: boolean,
  ) {
    switch (result.status) {
      case "success":
      case "no_change": {
        cancelPending();
        // After replay the entry just applied heads the opposite stack.
        const undone =
          command.kind === "replay" && command.request.direction === "undo";
        const replayed = undone
          ? result.data.history.redo
          : result.data.history.undo;
        const defaultMsg =
          command.kind === "swap"
            ? "Shifts swapped."
            : command.kind === "pair"
              ? command.message
              : command.kind === "add"
                ? "Shift added."
                : command.kind === "replay"
                  ? replayed?.summary
                    ? `${undone ? "Undid" : "Redid"}: ${replayed.summary}`
                    : undone
                      ? "Undone."
                      : "Redone."
                  : result.data.history.undo?.summary
                    ? result.data.history.undo.summary
                    : command.request.action.kind === "lock"
                      ? "Shift locked."
                      : command.request.action.kind === "unlock"
                        ? "Shift unlocked."
                        : command.request.action.kind === "open"
                          ? "Shift marked open."
                          : command.request.action.kind === "assign"
                            ? "Shift assigned."
                            : "Saved.";
        setFeedback({
          message: [
            result.status === "success"
              ? defaultMsg
              : "No changes were needed.",
            ...(result.status === "success"
              ? (result.warnings ?? []).map((w) => w.message)
              : []),
          ].join(" "),
          stale: false,
          failed: false,
        });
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
        setPending({ ...command, outcome: result.data, advance });
        return;
      case "stale_revision":
      case "blocked":
      case "validation_error":
      case "failure":
        cancelPending();
        setFeedback({
          message: editError(result.error),
          stale: result.status === "stale_revision",
          failed: true,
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
      setFeedback(null);
      try {
        const result = await send(command, ids);
        if (!isCurrent()) {
          if (result.status === "success") onOutdated();
          return;
        }
        outcome(result, command, advance);
        if (result.status === "success" && advance) await onAdvance(isCurrent);
      } catch (e) {
        if (isCurrent()) {
          cancelPending();
          setFeedback({ message: errorText(e), stale: true, failed: true });
        }
      }
    });
  }

  function editFor(
    targetRow: Assignment,
    action: EditorAction,
    advance = false,
  ) {
    if (!schedule) return;
    void submit(
      {
        kind: "edit",
        request: {
          schedule_id: schedule.id,
          assignment_id: targetRow.id,
          expected_assignment_revision: targetRow.revision,
          expected_schedule_revision: schedule.revision,
          action,
        },
      },
      advance,
    );
  }

  function performSwap(first: Assignment, second: Assignment) {
    if (!schedule || first.id === second.id) return;
    void submit({
      kind: "swap",
      request: {
        schedule_id: schedule.id,
        first_assignment_id: first.id,
        second_assignment_id: second.id,
        expected_first_assignment_revision: first.revision,
        expected_second_assignment_revision: second.revision,
        expected_schedule_revision: schedule.revision,
      },
    });
  }

  function replay(head: Head | null) {
    if (head && schedule) {
      const { action: _action, summary: _summary, ...request } = head;
      void _action;
      void _summary;
      void submit({
        kind: "replay",
        request: {
          schedule_id: schedule.id,
          ...request,
        },
      });
    }
  }

  function addFor(request: Omit<AddShiftRequest, "acknowledged_warning_ids">) {
    void submit({ kind: "add", request });
  }

  function remove(targetRow: Assignment) {
    if (!schedule) return;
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
        if (!isCurrent()) {
          if (result.status === "success") onOutdated();
          return;
        }
        if (result.status === "success") {
          setFeedback({
            message: [
              "Shift removed.",
              ...(result.warnings ?? []).map((w) => w.message),
            ].join(" "),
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
    void submit(pending, pending.advance, ids);
  }
  function batchEdit(
    targets: readonly Assignment[],
    kind: "lock" | "unlock" | "open",
  ) {
    if (!schedule || targets.length === 0) return;
    const eligible = targets.filter((row) => batchEditApplies(kind, row));
    if (eligible.length === 0) {
      setFeedback({
        message: "No selected shifts needed that change.",
        stale: false,
        failed: false,
      });
      return;
    }
    void runOperation(async (isCurrent) => {
      setFeedback(null);
      cancelPending();
      let scheduleRevision = schedule.revision;
      let applied = 0;
      const action: EditorAction = { kind };
      try {
        for (const row of eligible) {
          const command: StepCommand = {
            kind: "edit",
            request: {
              schedule_id: schedule.id,
              assignment_id: row.id,
              expected_assignment_revision: row.revision,
              expected_schedule_revision: scheduleRevision,
              action,
            },
          };
          const result = await send(command, null);
          if (!isCurrent()) {
            if (result.status === "success" || applied > 0) onOutdated();
            return;
          }
          if (result.status === "success") {
            applied += 1;
            scheduleRevision = result.data.schedule.revision;
            onApplied(command, result.data);
          } else if (result.status === "no_change") {
            scheduleRevision = result.data.schedule.revision;
            onApplied(command, result.data);
          } else if (result.status === "requires_confirmation") {
            setPending({ ...command, outcome: result.data, advance: false });
            if (applied > 0) {
              setFeedback({
                message: `Updated ${applied} of ${countShifts(eligible.length)}. Review the warnings for the next one; the rest were not changed.`,
                stale: false,
                failed: false,
              });
            }
            return;
          } else {
            outcome(result, command, false);
            if (applied > 0 && "error" in result) {
              setFeedback({
                message: `Updated ${applied} of ${countShifts(eligible.length)}, then stopped. ${editError(result.error)}`,
                stale: result.status === "stale_revision",
                failed: true,
              });
            }
            return;
          }
        }
        const verb =
          kind === "lock"
            ? "Locked"
            : kind === "unlock"
              ? "Unlocked"
              : "Marked open";
        setFeedback({
          message: `${verb} ${countShifts(applied)}.`,
          stale: false,
          failed: false,
        });
      } catch (e) {
        if (isCurrent()) {
          cancelPending();
          if (applied > 0) onOutdated();
          setFeedback({ message: errorText(e), stale: true, failed: true });
        }
      }
    });
  }

  // The server analyzes, confirms and saves both moves together, so the
  // chain is never half applied and one undo reverts it.
  function applyDominoChain(
    target: Assignment,
    empAId: string,
    empAName: string,
    shiftA: Assignment,
    empBId: string,
    empBName: string,
  ) {
    if (!schedule || target.id === shiftA.id) return;
    void submit({
      kind: "pair",
      request: {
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
      message: `Domino chain applied: ${empBName} covered ${displayLocalDate(shiftA.schedule_date)} and ${empAName} took this shift.`,
    });
  }

  return {
    pending,
    cancelPending,
    editFor,
    batchEdit,
    applyDominoChain,
    performSwap,
    replay,
    addFor,
    remove,
    confirm,
  };
}
