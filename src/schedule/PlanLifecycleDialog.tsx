import { Confirmation } from "../RecordControls";
import { readCommandResult, type CommandResult } from "../lib/ipc";
import { displayLocalDate } from "../lib/localDate";
import { plural } from "../lib/text";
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
import { PlanTags } from "./PlanTags";
import type { RunOperation } from "./useWorkspaceOperation";

export type Lifecycle =
  | { kind: "archive" | "reopen" | "details"; schedule: Schedule }
  | { kind: "delete"; schedule: Schedule; preview: ScheduleDeletion };

/** "The draft and all 12 shifts" / "The draft and its 1 shift" / "The draft". */
function deletionSubject(shiftCount: number) {
  if (shiftCount === 0) return "The draft";
  if (shiftCount === 1) return "The draft and its 1 shift";
  return `The draft and all ${plural(shiftCount, "shift")}`;
}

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

  const schedule = lifecycle.schedule;
  const identityCard = (extra?: string) => (
    <div className="panel-quiet lifecycle-summary">
      <div className="lifecycle-summary-top">
        <strong>{schedule.name}</strong>
        <span className="cluster">
          <PlanTags schedule={schedule} current={isCurrent} />
        </span>
      </div>
      <p className="fine-print">
        <span className="display">
          {displayLocalDate(schedule.start_date)} –{" "}
          {displayLocalDate(schedule.end_date)}
        </span>
        {extra ? ` · ${extra}` : ""}
        {planDetail ? ` · ${planDetail}` : ""}
      </p>
    </div>
  );

  return (
    <>
      {lifecycle.kind === "reopen" && (
        <Confirmation
          title={`Reopen ${schedule.name}?`}
          tone="warning"
          busy={busy}
          onConfirm={() => void confirmLifecycle()}
          onCancel={onClose}
          confirmLabel="Reopen as draft"
          busyLabel="Reopening…"
        >
          {identityCard()}
          <p>
            This final schedule will become an editable draft, and undo/redo
            history will start empty.
          </p>
          <div className="notice notice-warn">
            <p>
              <strong>Amendment workflow:</strong> Reopening saves this final
              roster. After making your edits, open{" "}
              <strong>Changes since last final</strong> to see which shifts
              changed.
            </p>
            <p>
              If you recorded a publication, reopening clears its date but keeps
              the roster staff received. Open{" "}
              <strong>Changes since publication</strong> to copy shift updates
              for only the affected staff. Then finalize again and record the
              new publication date.
            </p>
          </div>
        </Confirmation>
      )}
      {lifecycle.kind === "archive" && (
        <Confirmation
          title={`Archive ${schedule.name}?`}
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
          {identityCard()}
          <p>
            The schedule and its shifts stay available, read-only, under{" "}
            <strong>Archived</strong> in All schedules.
          </p>
          <div className="notice notice-error">
            <p>
              Archiving cannot be undone.
              {isCurrent && " It also stops being the current schedule."}
              {hasDraftNotes && " Unsaved shift notes will be discarded."}
            </p>
          </div>
        </Confirmation>
      )}
      {lifecycle.kind === "delete" && (
        <Confirmation
          title={`Delete ${lifecycle.preview.name}?`}
          busy={busy}
          danger
          onConfirm={() => void confirmLifecycle()}
          onCancel={onClose}
          confirmLabel="Delete draft"
          busyLabel="Deleting…"
        >
          {identityCard(plural(lifecycle.preview.assignment_count, "shift"))}
          <div className="notice notice-error">
            <p>
              <strong>Permanent deletion:</strong>{" "}
              {deletionSubject(lifecycle.preview.assignment_count)} will be
              removed and cannot be recovered.
              {hasDraftNotes && " Unsaved shift notes will be discarded."}
              {lifecycle.preview.is_current &&
                " Your current schedule selection will also be cleared."}
            </p>
          </div>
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
