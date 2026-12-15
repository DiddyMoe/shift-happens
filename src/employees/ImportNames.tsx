import { useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";

interface NameLink {
  label_key: string;
  label: string;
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
  async function forget(link: NameLink) {
    setBusy(true);
    setError("");
    try {
      readCommandResult(
        await desktopInvoke<null>("remove_import_name", {
          request: { label_key: link.label_key },
        }),
      );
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
      <span>Also matched in schedule imports as</span>
      {list.map((link) => (
        <span className="tag tag-muted" key={link.label_key}>
          {link.label}
          <button
            type="button"
            className="btn-link"
            disabled={busy}
            aria-label={`Forget ${link.label}`}
            onClick={() => void forget(link)}
          >
            Forget
          </button>
        </span>
      ))}
      {error && (
        <span className="field-help" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
