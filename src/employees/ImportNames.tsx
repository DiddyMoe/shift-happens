import { useRef, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { announce, useAnnouncement } from "../lib/announce";
import { LoadError } from "../RecordControls";

interface NameLink {
  label_key: string;
  label: string;
}

/**
 * The last enabled control in the same form that comes before `row`.
 * Unchosen options are skipped, so a second keypress cannot change a choice.
 */
function controlBefore(row: HTMLElement | null): HTMLElement | null {
  const scope = row?.closest("form");
  if (!row || !scope) return null;
  const controls = scope.querySelectorAll<HTMLElement>(
    "button:enabled:not([aria-pressed='false']), input:enabled, select:enabled, textarea:enabled",
  );
  let found: HTMLElement | null = null;
  for (const control of controls) {
    if (row.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_PRECEDING)
      found = control;
  }
  return found;
}

/** Sheet names a schedule import remembered for this employee. */
export function ImportNames({ employeeId }: { employeeId: string }) {
  const names = useCommandQuery(employeeId, () =>
    desktopInvoke<NameLink[]>("list_import_names", {
      request: { employee_id: employeeId },
    }),
  );
  // Forgotten names leave the list here. A second read could fail and leave
  // a name on screen after it was forgotten.
  const [forgotten, setForgotten] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useAnnouncement(error, "assertive");
  const chips = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  async function forget(link: NameLink, index: number) {
    setBusy(true);
    setError("");
    try {
      readCommandResult(
        await desktopInvoke<null>("remove_import_name", {
          request: { label_key: link.label_key },
        }),
      );
      setForgotten((current) => [...current, link.label_key]);
      announce(`Schedule imports will no longer match "${link.label}".`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      // The pressed button was disabled, and leaves with its chip. Focus moves
      // to the button now in its place, or the one before it. When the last
      // chip goes this row goes too, so focus moves to the form control before
      // it.
      const before = controlBefore(chips.current);
      focusAfterRender(() => {
        const buttons = chips.current?.querySelectorAll("button");
        return buttons?.[Math.min(index, buttons.length - 1)] ?? before;
      }, true);
    }
  }
  if (names.error)
    return (
      <LoadError
        message={`Names remembered from schedule imports could not be loaded. ${names.error}`}
        onRetry={names.reload}
      />
    );
  const list = names.stale
    ? []
    : (names.data ?? []).filter((link) => !forgotten.includes(link.label_key));
  if (!list.length && !error) return null;
  return (
    <div className="import-names-known">
      <span className="import-names-label">
        Also matched in schedule imports as
      </span>
      <div className="import-names-chips" ref={chips}>
        {list.map((link, index) => (
          <span className="import-alias-chip" key={link.label_key}>
            <span>{link.label}</span>
            <button
              type="button"
              className="import-alias-remove"
              disabled={busy}
              aria-label={`Forget ${link.label}`}
              title={`Forget "${link.label}"`}
              onClick={() => void forget(link, index)}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      {error && <span className="import-alias-error">{error}</span>}
    </div>
  );
}
