import type { KeyboardEvent, ReactNode } from "react";

/** One fact: its name, the sentence or the editor in its place, and what can
 * be done about it. */
export function FactRow({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="person-fact">
      <dt>{title}</dt>
      <dd>
        <div className="person-fact-text">{children}</div>
        {action && <div className="person-fact-action">{action}</div>}
      </dd>
    </div>
  );
}

/** The field of one fact, with Save and Cancel for that fact alone. */
export function FactForm({
  title,
  dirty,
  busy,
  onSave,
  onCancel,
  children,
}: {
  title: string;
  dirty: boolean;
  busy: boolean;
  onSave: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.defaultPrevented || event.repeat) return;
    if (event.key === "Escape" && !dirty && !busy) {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "s"
    ) {
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }
  }
  return (
    <form
      className="person-form"
      aria-label={title}
      aria-busy={busy}
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onSave();
      }}
    >
      {children}
      {/* aria-disabled keeps focus on the button while the save runs. */}
      <div className="person-form-actions">
        <button className="btn btn-primary" type="submit" aria-disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
        <button
          className="btn"
          type="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
