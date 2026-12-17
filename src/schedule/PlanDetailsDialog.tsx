import { formatLocalTimestamp } from "../lib/fileDetails";
import { DirtySwitchDialog, RecordNameField } from "../RecordControls";
import { useDialogDraft } from "../hooks/useWindowDraft";
import { useState, type SubmitEvent } from "react";
import { ModalDialog } from "../components/ModalDialog";
import { useAnnouncement } from "../lib/announce";
import { NotesInput } from "../components/RecordFields";
import { displayLocalDate } from "../lib/localDate";
import type { Schedule } from "../lib/schedules";
import { PlanTags } from "./PlanTags";

/** A schedule's name, notes, and record history. Draft names and notes are
 * editable here; final and archived schedules are shown read-only. */
export function PlanDetailsDialog({
  schedule,
  isCurrent,
  busy,
  error,
  stale,
  onSave,
  onClose,
}: {
  schedule: Schedule;
  isCurrent: boolean;
  busy: boolean;
  error: string;
  stale: boolean;
  onSave: (name: string, notes: string | null) => void;
  onClose: () => void;
}) {
  const editable = schedule.status === "draft" && !schedule.archived_at;
  const [name, setName] = useState(schedule.name);
  const [notes, setNotes] = useState(schedule.notes ?? "");
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || busy || stale || !name.trim()) return;
    onSave(name, notes.trim() ? notes : null);
  }
  const unchanged = name === schedule.name && notes === (schedule.notes ?? "");
  const { requestClose, confirmation } = useDialogDraft(
    editable && !unchanged,
    "details for " + schedule.name,
    onClose,
  );
  const staleHint =
    "Copy your edits before closing and reloading the schedule.";
  useAnnouncement(
    error ? (stale ? `${error} ${staleHint}` : error) : null,
    "assertive",
  );
  return (
    <>
      <ModalDialog
        closedby={unchanged ? "any" : "closerequest"}
        className="dialog"
        aria-labelledby="plan-details-title"
        busy={busy}
        onClose={requestClose}
      >
        <div className="plan-details-head">
          <h2 id="plan-details-title">
            {editable ? "Rename and notes" : "Schedule details"}
          </h2>
          <div className="plan-details-meta">
            <span className="cluster">
              <PlanTags schedule={schedule} current={isCurrent} />
            </span>
            <span className="display fine-print">
              {displayLocalDate(schedule.start_date)} –{" "}
              {displayLocalDate(schedule.end_date)}
            </span>
          </div>
        </div>
        {editable ? (
          <form id="plan-details-form" onSubmit={submit}>
            <div className="stack">
              <RecordNameField
                label="Schedule name"
                value={name}
                disabled={busy}
                onChange={setName}
              />
              <label>
                Notes
                <NotesInput
                  value={notes}
                  rows={3}
                  disabled={busy}
                  onChange={setNotes}
                />
              </label>
              <p className="field-help">
                Date ranges stay fixed once a schedule is created. Generate a
                new draft if you need different dates.
              </p>
            </div>
          </form>
        ) : null}
        <dl className="facts plan-details-facts">
          {!editable && (
            <>
              <dt>Name</dt>
              <dd>{schedule.name}</dd>
              <dt>Notes</dt>
              <dd className="prewrap">{schedule.notes || "No notes."}</dd>
            </>
          )}
          <dt>Created</dt>
          <dd>{formatLocalTimestamp(schedule.created_at)}</dd>
          <dt>Last updated</dt>
          <dd>{formatLocalTimestamp(schedule.updated_at)}</dd>
          {schedule.archived_at && (
            <>
              <dt>Archived</dt>
              <dd>{formatLocalTimestamp(schedule.archived_at)}</dd>
            </>
          )}
        </dl>
        {error && (
          <p className="notice notice-error">
            {error} {stale && staleHint}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={requestClose}
          >
            {editable ? "Cancel" : "Close"}
          </button>
          {editable && (
            <button
              type="submit"
              form="plan-details-form"
              className="btn btn-primary"
              disabled={busy || stale || !name.trim() || unchanged}
            >
              {busy ? "Saving…" : "Save"}
            </button>
          )}
        </div>
      </ModalDialog>
      {confirmation && <DirtySwitchDialog {...confirmation} />}
    </>
  );
}
