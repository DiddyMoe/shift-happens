/**
 * Sticky unsaved-changes bar for master-detail forms.
 */
export function DirtyBar({
  dirty,
  busy = false,
  saveLabel = "Save changes",
  onDiscard,
  onSave,
}: {
  dirty: boolean;
  busy?: boolean | undefined;
  saveLabel?: string | undefined;
  onDiscard: () => void;
  onSave?: (() => void) | undefined;
}) {
  if (!dirty) return null;
  return (
    <div className="dirty-bar" role="status" aria-live="polite">
      <span className="dirty-bar-label">
        <span className="dirty-dot" aria-hidden="true" />
        Unsaved changes
      </span>
      <div className="cluster" style={{ gap: 6 }}>
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          disabled={busy}
          onClick={onDiscard}
        >
          Discard
        </button>
        {onSave && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={onSave}
          >
            {busy ? "Saving…" : saveLabel}
          </button>
        )}
      </div>
    </div>
  );
}
