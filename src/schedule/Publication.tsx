import { useState } from "react";
import { Confirmation } from "../RecordControls";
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
  detail,
  initial,
  today,
  onSaved,
  onBusy,
  onDirty,
}: {
  plan: Schedule;
  detail: string | undefined;
  initial: string | null;
  today: string;
  onSaved?: () => void;
  onBusy?: (busy: boolean) => void;
  onDirty?: (dirty: boolean) => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial ?? "");
  const [incomplete, setIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");
  const label = planLabel(plan) + (detail ? " · " + detail : "");
  const dirty = incomplete || draft !== (saved ?? "");
  const invalid = incomplete || (draft !== "" && !parseLocalDate(draft).ok);
  const clearing = !invalid && !draft && !!saved;
  const disabled = busy || !dirty || invalid || draft > today;
  useWindowDraft(dirty, "publication date for " + label);
  function editDate(input: HTMLInputElement) {
    // A partially filled native date has the same value as an empty one.
    const partial = input.validity.badInput;
    setIncomplete(partial);
    setDraft(input.value);
    onDirty?.(partial || input.value !== (saved ?? ""));
    setError("");
  }
  async function save() {
    if (disabled) return;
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
        if (disabled) return;
        if (clearing) setConfirmClear(true);
        else void save();
      }}
    >
      <div>
        <strong>{plan.name}</strong>
        <div className="fine-print">
          {plan.start_date} – {plan.end_date}
          {plan.archived_at && " · Archived"}
          {detail && " · " + detail}
        </div>
      </div>
      {plan.archived_at ? (
        <span>{saved ?? "—"}</span>
      ) : (
        <div className="cluster">
          <input
            aria-label={"Publication date for " + label}
            type="date"
            max={today}
            min="0001-01-01"
            value={draft}
            onChange={(e) => editDate(e.currentTarget)}
            onKeyUp={(e) => {
              // Erasing the final segment can change validity without
              // changing the empty string exposed by the date control.
              if (e.currentTarget.validity.badInput !== incomplete)
                editDate(e.currentTarget);
            }}
            disabled={busy}
          />
          <button className="btn btn-sm" disabled={disabled}>
            {busy
              ? "Saving…"
              : clearing
                ? "Clear publication…"
                : saved
                  ? "Update date"
                  : "Record publication"}
          </button>
        </div>
      )}
      <span role="status">{leadTime(plan.start_date, saved)}</span>
      {invalid && (
        <p role="alert">Enter a complete date or clear all the date fields.</p>
      )}
      {!invalid && draft > today && !plan.archived_at && (
        <p role="alert">Choose today or an earlier publication date.</p>
      )}
      {clearing && (
        <p className="notice notice-warn">
          Clearing this publication also removes its saved staff comparison.
        </p>
      )}
      {confirmClear && (
        <Confirmation
          title="Clear publication?"
          confirmLabel="Clear publication"
          danger
          busy={busy}
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => {
            setConfirmClear(false);
            void save();
          }}
        >
          <p>
            This removes the publication date ({saved}) and the saved staff
            comparison for {label}. The schedule itself will be kept.
          </p>
        </Confirmation>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
