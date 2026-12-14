import { useState } from "react";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { localDateOrdinal, parseLocalDate } from "../lib/localDate";
import { errorText } from "../lib/recordFeedback";
import { planLabel, type Schedule } from "../lib/schedules";

function leadTime(start: string, published: string | null) {
  const a = parseLocalDate(start),
    b = parseLocalDate(published ?? "");
  if (!a.ok || !b.ok) return "Not recorded";
  const days = localDateOrdinal(a.value) - localDateOrdinal(b.value);
  return days === 0
    ? "Start day"
    : Math.abs(days) +
        " " +
        (Math.abs(days) === 1 ? "day" : "days") +
        (days > 0 ? " before start" : " after start");
}

export function Publication({
  plan,
  initial,
  today,
  onSaved,
  onBusy,
  onDirty,
}: {
  plan: Schedule;
  initial: string | null;
  today: string;
  onSaved?: () => void;
  onBusy?: (busy: boolean) => void;
  onDirty?: (dirty: boolean) => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useWindowDraft(draft !== (saved ?? ""), "publication date for " + plan.name);
  async function save() {
    if (
      busy ||
      draft === (saved ?? "") ||
      draft > today ||
      (draft && !parseLocalDate(draft).ok)
    )
      return;
    setBusy(true);
    onBusy?.(true);
    setError("");
    try {
      const value = readCommandResult(
        await desktopInvoke<string | null>("update_roster_publication", {
          request: {
            schedule_id: plan.id,
            expected_revision: plan.revision,
            expected_date: saved,
            published_on: draft || null,
          },
        }),
      );
      setSaved(value);
      onDirty?.(false);
      onSaved?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }
  return (
    <form
      className="publication-row"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div>
        <strong>{plan.name}</strong>
        <div className="fine-print">
          {plan.start_date} – {plan.end_date}
          {plan.archived_at && " · Archived"}
        </div>
      </div>
      {plan.archived_at ? (
        <span>{saved ?? "—"}</span>
      ) : (
        <div className="cluster">
          <input
            aria-label={"Publication date for " + planLabel(plan)}
            type="date"
            max={today}
            min="0001-01-01"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              onDirty?.(e.target.value !== (saved ?? ""));
              setError("");
            }}
            disabled={busy}
          />
          <button
            className="btn btn-sm"
            disabled={busy || (saved ?? "") === draft || draft > today}
          >
            {busy
              ? "Saving…"
              : !draft && saved
                ? "Clear publication"
                : saved
                  ? "Update date"
                  : "Record publication"}
          </button>
        </div>
      )}
      <span role="status">{leadTime(plan.start_date, saved)}</span>
      {draft > today && !plan.archived_at && (
        <p role="alert">Choose today or an earlier publication date.</p>
      )}
      {!draft && saved && (
        <p className="notice notice-warn">
          Clearing this publication also removes its saved staff comparison.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
