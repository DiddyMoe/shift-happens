import { useRef, useState } from "react";
import { ModalDialog } from "../components/ModalDialog";
import { RecordStatusTag } from "../components/RecordStatusTag";
import type { Employee } from "../lib/employees";
import { displayLocalDateWithWeekday } from "../lib/localDate";
import { Confirmation, RecordFeedback } from "../RecordControls";
import { EntryForm } from "./EntryForm";
import { entryHours } from "./intervalPreview";
import type { useEntryEditor } from "./useEntryEditor";

type EditorProps = {
  editor: ReturnType<typeof useEntryEditor>;
  employees: readonly Employee[];
  coworkerCount?: number | undefined;
};

function formatDateSpan(start: string, end: string) {
  if (!start && !end) return "";
  if (start === end) return displayLocalDateWithWeekday(start);
  return `${displayLocalDateWithWeekday(start)} – ${displayLocalDateWithWeekday(end)}`;
}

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
          title={`Archive ${"entry_type" in confirmation ? "availability" : "PTO"} entry?`}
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
            {props.employees.find((e) => e.id === confirmation.employee_id)
              ?.display_name ?? "this employee"}
            ,{" "}
            {confirmation.start_date === confirmation.end_date
              ? confirmation.start_date
              : `${confirmation.start_date} through ${confirmation.end_date}`}{" "}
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
  if (!draft) return null;
  const noun = "entry_type" in draft.data ? "availability" : "PTO";
  const title = `${draft.row ? "Edit" : "New"} ${noun} entry`;
  const employeeName = employees.find(
    (e) => e.id === draft.data.employee_id,
  )?.display_name;
  const dateSpan = formatDateSpan(draft.data.start_date, draft.data.end_date);
  const subtitle = [employeeName, dateSpan].filter(Boolean).join(" · ");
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
            <h2>{title}</h2>
            {draft.row && <RecordStatusTag record={draft.row} />}
          </div>
          {subtitle && <p className="entry-sheet-sub">{subtitle}</p>}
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
        />
      </div>
    </ModalDialog>
  );
}
