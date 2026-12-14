/** Metadata returned by the desktop for editable, archivable records. */
export interface RecordMetadata {
  readonly id: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
  readonly revision: number;
}

export interface SeededRecord extends RecordMetadata {
  readonly seed_key: string | null;
}

/** Send only the identity and revision read by the editor. */
export function revisionRequest({
  id,
  revision,
}: Pick<RecordMetadata, "id" | "revision">) {
  return { id, expected_revision: revision };
}

/** Run the normal form submission from the unsaved-changes dialog.
 * Invalid controls can take focus only after the modal has closed. */
export function submitBeforeSwitch(form: HTMLFormElement | null) {
  if (!form) return;
  if (form.checkValidity()) form.requestSubmit();
  else
    requestAnimationFrame(() => {
      if (form.isConnected) form.reportValidity();
    });
}
