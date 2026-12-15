import { useCallback, useState } from "react";
import { editorFindingLabels } from "../lib/editorText";
import { describeError } from "../lib/errors";
import {
  unreachableResult,
  type AppError,
  type CommandResult,
} from "../lib/ipc";
import { errorText, type Feedback } from "../lib/recordFeedback";
import {
  addShift,
  editAssignment,
  removeShift,
  replayAssignment,
  swapAssignments,
  type ActionRequest,
  type AddShiftRequest,
  type EditorAction,
  type EditorOutcome,
  type Head,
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
      kind: "replay";
      request: Omit<ReplayRequest, "acknowledged_warning_ids">;
    }
  | { kind: "add"; request: Omit<AddShiftRequest, "acknowledged_warning_ids"> };
type Pending = EditCommand & { outcome: EditorOutcome; advance: boolean };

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
  onRemoved,
  onAdvance,
  onOutdated,
}: {
  schedule: Schedule | undefined;
  runOperation: RunOperation;
  setFeedback: (feedback: Feedback | null) => void;
  onSaved: (command: EditCommand, data: EditorOutcome) => void;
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
      case "no_change":
        cancelPending();
        setFeedback({
          message: [
            result.status === "success"
              ? command.kind === "swap"
                ? "Shifts swapped."
                : command.kind === "add"
                  ? "Shift added."
                  : "Saved."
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
  return {
    pending,
    cancelPending,
    editFor,
    performSwap,
    replay,
    addFor,
    remove,
    confirm,
  };
}
