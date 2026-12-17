import { useEffect, useRef, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { announce, useAnnouncement } from "../lib/announce";

interface NameLink {
  label_key: string;
  label: string;
}

/**
 * The last enabled control in the same fieldset that comes before `row`.
 * Unchosen options are skipped, so a second keypress cannot change a choice.
 */
function controlBefore(row: HTMLElement | null): HTMLElement | null {
  const scope = row?.closest("fieldset");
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useAnnouncement(error, "assertive");
  const chips = useRef<HTMLDivElement>(null);
  // The pressed chip leaves with the reload, so focus moves to the chip that
  // takes its place (or the one before it) once the new list is shown. When
  // the last chip goes this row goes too, so focus moves to the form control
  // before it.
  const refocusAt = useRef<number | null>(null);
  const before = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const at = refocusAt.current;
    if (at === null) return;
    refocusAt.current = null;
    const buttons = chips.current?.querySelectorAll("button");
    const next = buttons?.[Math.min(at, buttons.length - 1)];
    (next ?? before.current)?.focus();
    before.current = null;
  }, [names.data]);
  async function forget(link: NameLink, index: number) {
    setBusy(true);
    setError("");
    try {
      readCommandResult(
        await desktopInvoke<null>("remove_import_name", {
          request: { label_key: link.label_key },
        }),
      );
      refocusAt.current = index;
      before.current = controlBefore(chips.current);
      announce(`Schedule imports will no longer match "${link.label}".`);
      names.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const list = names.stale ? [] : (names.data ?? []);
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
