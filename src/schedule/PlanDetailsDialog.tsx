import { DirtySwitchDialog } from "../RecordControls";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { useState, type FormEvent } from "react";
import { useModalDialog } from "../hooks/useModalDialog";
import { NOTES_PLACEHOLDER } from "../lib/appManifest";
import { trapDialogFocus } from "../lib/dialogFocus";
import { displayLocalDate } from "../lib/localDate";
import type { Schedule } from "../lib/schedules";
import { PlanTags } from "./PlanTags";

function friendlyTimestamp(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : parsed.toLocaleString();
}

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
  const dialog = useModalDialog();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || busy || stale || !name.trim()) return;
    onSave(name, notes.trim() ? notes : null);
  }
  const unchanged = name === schedule.name && notes === (schedule.notes ?? "");
  const [confirmClose, setConfirmClose] = useState(false);
  const dirty = editable && !unchanged;
  useWindowDraft(dirty, "details for " + schedule.name);
  function requestClose() {
    if (busy) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  }
  return (
    <>
      <dialog
        closedby={unchanged ? "any" : "closerequest"}
        ref={dialog}
        className="dialog plan-details"
        aria-labelledby="plan-details-title"
        onKeyDown={trapDialogFocus}
        onCancel={(e) => {
          e.preventDefault();
          requestClose();
        }}
      >
        <h2 id="plan-details-title">
          {editable ? "Rename and notes" : "Schedule details"}
        </h2>
        <form id="plan-details-form" onSubmit={submit}>
          {editable ? (
            <div className="stack">
              <label>
                Schedule name
                <input
                  required
                  maxLength={120}
                  value={name}
                  disabled={busy}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label>
                Notes
                <textarea
                  maxLength={4000}
                  placeholder={NOTES_PLACEHOLDER}
                  value={notes}
                  disabled={busy}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </label>
              <p className="field-help">
                Date ranges stay fixed once a schedule is created. Generate a
                new draft if you need different dates.
              </p>
            </div>
          ) : (
            <dl className="facts">
              <dt>Name</dt>
              <dd>{schedule.name}</dd>
              <dt>Notes</dt>
              <dd className="prewrap">{schedule.notes || "No notes."}</dd>
            </dl>
          )}
        </form>
        <dl className="facts plan-details-facts">
          <dt>Status</dt>
          <dd className="cluster">
            <PlanTags schedule={schedule} current={isCurrent} />
          </dd>
          <dt>Dates</dt>
          <dd className="display">
            {displayLocalDate(schedule.start_date)} to{" "}
            {displayLocalDate(schedule.end_date)}
          </dd>
          <dt>Created</dt>
          <dd>{friendlyTimestamp(schedule.created_at)}</dd>
          <dt>Last updated</dt>
          <dd>{friendlyTimestamp(schedule.updated_at)}</dd>
          {schedule.archived_at && (
            <>
              <dt>Archived</dt>
              <dd>{friendlyTimestamp(schedule.archived_at)}</dd>
            </>
          )}
        </dl>
        {error && (
          <p role="alert" className="notice notice-error">
            {error}{" "}
            {stale &&
              "Copy your edits before closing and reloading the schedule."}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className={editable ? "btn" : "btn btn-primary"}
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
      </dialog>
      {confirmClose && (
        <DirtySwitchDialog
          subject={"details for " + schedule.name}
          onCancel={() => setConfirmClose(false)}
          onDiscard={onClose}
        />
      )}
    </>
  );
}
