import { useEffect, useRef, useState } from "react";
import { ModalDialog } from "../components/ModalDialog";
import { RecordStatusTag } from "../components/RecordStatusTag";
import type { Employee } from "../lib/employees";
import { displayFriendlyDate } from "../lib/localDate";
import { Confirmation, RecordFeedback } from "../RecordControls";
import { EntryForm } from "./EntryForm";
import { entryHours } from "./intervalPreview";
import type { useEntryEditor } from "./useEntryEditor";

type EditorProps = {
  editor: ReturnType<typeof useEntryEditor>;
  employees: readonly Employee[];
  coworkerCount?: number | undefined;
};

export function EntryEditor(props: EditorProps) {
  const { draft, confirmation, setConfirmation, busy, archive } = props.editor;
  const [archiveDiscardsEdits, setArchiveDiscardsEdits] = useState(false);
  return (
    <>
      {draft && (
        <EntryDrawer
          {...props}
          onRequestArchive={(dirty) => {
            setArchiveDiscardsEdits(dirty);
            setConfirmation(draft.row);
          }}
        />
      )}
      {confirmation && (
        <Confirmation
          title={`Archive ${"entry_type" in confirmation ? "availability" : "time off"} entry?`}
          confirmLabel="Archive"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={archive}
          onCancel={() => {
            setArchiveDiscardsEdits(false);
            setConfirmation(null);
          }}
        >
          <p>
            The entry for{" "}
            <strong>
              {props.employees.find((e) => e.id === confirmation.employee_id)
                ?.display_name ?? "this employee"}
            </strong>
            ,{" "}
            {confirmation.start_date === confirmation.end_date
              ? displayFriendlyDate(confirmation.start_date)
              : `${displayFriendlyDate(confirmation.start_date)} – ${displayFriendlyDate(confirmation.end_date)}`}{" "}
            ({entryHours(confirmation)}), will stop affecting schedules.
            Archiving can&rsquo;t be undone. Past schedules keep their copy.
            {draft &&
              archiveDiscardsEdits &&
              " Any unsaved edits will be discarded."}
          </p>
        </Confirmation>
      )}
    </>
  );
}

function EntryDrawer({
  editor,
  employees,
  coworkerCount,
  onRequestArchive,
}: EditorProps & { onRequestArchive: (dirty: boolean) => void }) {
  const closeRequest = useRef<(() => void) | null>(null);
  const { draft, busy, feedback, reload, save, close } = editor;
  const heading = useRef<HTMLHeadingElement>(null);
  const wasBusy = useRef(false);
  const initialKind: "availability" | "pto" =
    draft && "entry_type" in draft.data ? "availability" : "pto";
  const [liveKind, setLiveKind] = useState<"availability" | "pto">(initialKind);
  const [draftKey, setDraftKey] = useState(draft);
  if (draft !== draftKey) {
    setDraftKey(draft);
    setLiveKind(initialKind);
  }
  useEffect(() => {
    // Every control is disabled during a save or reload, which drops focus. The
    // title takes it, because Save can stay disabled while the dates are checked.
    if (wasBusy.current && !busy && document.activeElement === document.body)
      heading.current?.focus();
    wasBusy.current = busy;
  }, [busy]);
  if (!draft) return null;
  const noun = liveKind === "availability" ? "availability" : "time off";
  const title = `${draft.row ? "Edit" : "New"} ${noun} entry`;
  return (
    <ModalDialog
      className="sheet entry-sheet"
      aria-label={title}
      busy={busy}
      onClose={() => closeRequest.current?.()}
    >
      <div className="sheet-header">
        <div className="entry-sheet-heading">
          <div className="cluster">
            <h2 ref={heading} tabIndex={-1}>
              {title}
            </h2>
            {draft.row && <RecordStatusTag record={draft.row} />}
          </div>
        </div>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          disabled={busy}
          onClick={() => closeRequest.current?.()}
        >
          Close
        </button>
      </div>
      {feedback && (
        <div className="sheet-feedback-pin">
          <RecordFeedback feedback={feedback} busy={busy} onReload={reload} />
        </div>
      )}
      <div className="sheet-body">
        <EntryForm
          coworkerCount={coworkerCount}
          noun={noun}
          row={draft.row}
          initial={draft.data}
          employees={employees}
          busy={busy}
          closeRequest={closeRequest}
          onSave={save}
          onCancel={close}
          onArchive={onRequestArchive}
          onKindChange={setLiveKind}
        />
      </div>
    </ModalDialog>
  );
}
