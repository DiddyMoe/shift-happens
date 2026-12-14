export type ActiveStatus = "active" | "inactive";
export type RecordFilter =
  "current" | "active" | "inactive" | "archived" | "all";
export const activeStatusLabels: Record<ActiveStatus, string> = {
  active: "Active",
  inactive: "Inactive",
};

export interface RecordStatus {
  active_status: ActiveStatus;
  archived_at: string | null;
}

export function matchesFilter(
  row: RecordStatus,
  filter: RecordFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "archived":
      return row.archived_at !== null;
    case "current":
      return row.archived_at === null;
    case "active":
      return row.archived_at === null && row.active_status === "active";
    case "inactive":
      return row.archived_at === null && row.active_status === "inactive";
  }
}
export const isActive = (row: RecordStatus) =>
  row.active_status === "active" && row.archived_at === null;
/** Marks an inactive or archived record in a choice list: " (inactive)". */
export const statusSuffix = (row: RecordStatus) =>
  row.archived_at
    ? " (archived)"
    : row.active_status === "inactive"
      ? " (inactive)"
      : "";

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
