import { Confirmation } from "../RecordControls";
import { readCommandResult, type CommandResult } from "../lib/ipc";
import { displayLocalDate } from "../lib/localDate";
import {
  errorText,
  mutationFeedback,
  type Feedback,
} from "../lib/recordFeedback";
import {
  archiveSchedule,
  deleteSchedule,
  reopenSchedule,
  updateSchedule,
  type Schedule,
  type ScheduleDeletion,
} from "../lib/schedules";
import { PlanDetailsDialog } from "./PlanDetailsDialog";
import type { RunOperation } from "./useWorkspaceOperation";

export type Lifecycle =
  | { kind: "archive" | "reopen" | "details"; schedule: Schedule }
  | { kind: "delete"; schedule: Schedule; preview: ScheduleDeletion };

// Always submit the revision captured when the manager opened the dialog.
export function PlanLifecycleDialog({
  lifecycle,
  planDetail,
  hasDraftNotes,
  isCurrent,
  busy,
  runOperation,
  feedback,
  setFeedback,
  onClose,
  onChanged,
  onDeleted,
}: {
  lifecycle: Lifecycle;
  planDetail: string | undefined;
  hasDraftNotes: boolean;
  isCurrent: boolean;
  busy: boolean;
  runOperation: RunOperation;
  feedback: Feedback | null;
  setFeedback: (feedback: Feedback | null) => void;
  onClose: () => void;
  onChanged: () => void;
  onDeleted: (schedule: Schedule) => void;
}) {
  async function confirmLifecycle() {
    const target = lifecycle.schedule;
    await runOperation(async (isActive) => {
      try {
        if (lifecycle.kind === "delete") {
          const result = await deleteSchedule(target.id, target.revision, true);
          if (!isActive()) return;
          readCommandResult(result);
          onClose();
          onDeleted(target);
          return;
        }
        if (lifecycle.kind !== "reopen") return;
        const result = await reopenSchedule(target.id, target.revision);
        if (!isActive()) return;
        readCommandResult(result);
        onChanged();
        setFeedback({
          message:
            result.status === "no_change"
              ? "This schedule is already a draft."
              : [
                  "Reopened as draft. Undo and redo start empty.",
                  result.status === "success"
                    ? (result.warnings
                        ?.map((warning) => warning.message)
                        .join(" ") ?? "")
                    : "",
                ]
                  .filter(Boolean)
                  .join(" "),
          stale: false,
          failed: false,
        });
      } catch (error) {
        if (isActive()) {
          onClose();
          setFeedback({ message: errorText(error), stale: true, failed: true });
        }
      }
    });
  }

  async function mutatePlan(
    run: () => Promise<CommandResult<Schedule>>,
    message: string,
  ) {
    await runOperation(async (isActive) => {
      setFeedback(null);
      try {
        const result = await run();
        if (!isActive()) return;
        mutationFeedback(result, onChanged, setFeedback, message);
        if (
          lifecycle.kind !== "details" &&
          result.status !== "success" &&
          result.status !== "no_change"
        )
          onClose();
      } catch (e) {
        if (isActive()) {
          if (lifecycle.kind !== "details") onClose();
          setFeedback({ message: errorText(e), stale: false, failed: true });
        }
      }
    });
  }

  return (
    <>
      {lifecycle.kind === "reopen" && (
        <Confirmation
          title="Reopen this final schedule?"
          busy={busy}
          onConfirm={() => void confirmLifecycle()}
          onCancel={onClose}
          confirmLabel="Reopen as draft"
          busyLabel="Reopening…"
        >
          <p>
            {lifecycle.schedule.name} will become an editable draft. Undo and
            redo start empty.
          </p>
          {planDetail && <p>{planDetail}</p>}
          <p>
            Reopening resets the publication date. You can still compare changes
            with the last roster staff received until you record a new
            publication.
          </p>
        </Confirmation>
      )}
      {lifecycle.kind === "archive" && (
        <Confirmation
          title={`Archive ${lifecycle.schedule.name}?`}
          busy={busy}
          danger
          onConfirm={() => {
            const target = lifecycle.schedule;
            void mutatePlan(
              () => archiveSchedule(target.id, target.revision),
              "Schedule archived. Find it in All schedules under Archived.",
            );
          }}
          onCancel={onClose}
          confirmLabel="Archive schedule"
          busyLabel="Archiving…"
        >
          <p>
            <strong>{lifecycle.schedule.name}</strong>,{" "}
            <span className="display">
              {displayLocalDate(lifecycle.schedule.start_date)} to{" "}
              {displayLocalDate(lifecycle.schedule.end_date)}
            </span>
            {planDetail && " · " + planDetail}
          </p>
          <p>
            The schedule and all its shifts stay available, read-only, under
            Archived in All schedules. Archiving cannot be undone.
            {isCurrent && " It also stops being the current schedule."}
          </p>
          {hasDraftNotes && (
            <p>Archiving will discard your unsaved shift notes.</p>
          )}
        </Confirmation>
      )}
      {lifecycle.kind === "delete" && (
        <Confirmation
          title="Delete draft schedule?"
          busy={busy}
          danger
          onConfirm={() => void confirmLifecycle()}
          onCancel={onClose}
          confirmLabel="Delete draft"
          busyLabel="Deleting…"
        >
          <p>
            “{lifecycle.preview.name}” and its{" "}
            {lifecycle.preview.assignment_count}{" "}
            {lifecycle.preview.assignment_count === 1 ? "shift" : "shifts"} will
            be permanently deleted. This can’t be undone.
          </p>
          {planDetail && <p>{planDetail}</p>}
          {hasDraftNotes && (
            <p>Deleting this draft will discard your unsaved shift notes.</p>
          )}
          {lifecycle.preview.is_current && (
            <p>
              It’s your current schedule; the current selection will be cleared.
            </p>
          )}
        </Confirmation>
      )}
      {lifecycle.kind === "details" && (
        <PlanDetailsDialog
          schedule={lifecycle.schedule}
          error={feedback?.failed ? feedback.message : ""}
          stale={!!feedback?.stale}
          isCurrent={isCurrent}
          busy={busy}
          onClose={onClose}
          onSave={(name, notes) => {
            const target = lifecycle.schedule;
            void mutatePlan(
              () => updateSchedule(target.id, target.revision, name, notes),
              "Name and notes saved.",
            );
          }}
        />
      )}
    </>
  );
}
