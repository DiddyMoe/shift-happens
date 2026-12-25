import { useState } from "react";
import { Confirmation } from "../RecordControls";
import { useWindowDraft } from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import {
  displayFriendlyDate,
  localDateOrdinal,
  parseLocalDate,
} from "../lib/localDate";
import { monthDay } from "../inbox/words";
import { errorText } from "../lib/recordFeedback";
import type { Schedule } from "../lib/schedules";
import { ownName, planLabel } from "../year/yearPlan";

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
  const [dateTouched, setDateTouched] = useState(false);
  const label = planLabel(plan) + (detail ? " · " + detail : "");
  const dirty = incomplete || draft !== (saved ?? "");
  const invalid = incomplete || (draft !== "" && !parseLocalDate(draft).ok);
  const clearing = !invalid && !draft && !!saved;
  const disabled = busy || !dirty || invalid || draft > today;
  // An owner that follows the edit names it itself.
  useWindowDraft(dirty && !onDirty, "publication date for " + label);
  const dateError = invalid
    ? "Enter a complete date or clear all the date fields."
    : draft > today && !plan.archived_at
      ? "Choose today or an earlier publication date."
      : "";
  // Shown while typing, read once the field has been left.
  useAnnouncement(dateTouched ? dateError : "");
  useAnnouncement(error || null, "assertive");
  function editDate(value: string, partial = false) {
    setIncomplete(partial);
    setDraft(value);
    onDirty?.(partial || value !== (saved ?? ""));
    setError("");
  }
  // A partially filled native date has the same value as an empty one.
  function editInput(input: HTMLInputElement) {
    editDate(input.value, input.validity.badInput);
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
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        if (clearing) setConfirmClear(true);
        else void save();
      }}
    >
      <div>
        <strong>{plan.name}</strong>
        {(ownName(plan) !== null || plan.archived_at || detail) && (
          <div className="fine-print">
            {ownName(plan) !== null &&
              `${monthDay(plan.start_date)} – ${monthDay(plan.end_date)}, ${plan.end_date.slice(0, 4)}`}
            {plan.archived_at &&
              `${ownName(plan) !== null ? " · " : ""}Archived`}
            {detail &&
              `${ownName(plan) !== null || plan.archived_at ? " · " : ""}${detail}`}
          </div>
        )}
      </div>
      {plan.archived_at ? (
        <span>{saved ? displayFriendlyDate(saved) : "—"}</span>
      ) : (
        <div className="cluster">
          <input
            aria-label={"Publication date for " + label}
            type="date"
            max={today}
            min="0001-01-01"
            value={draft}
            onChange={(e) => editInput(e.currentTarget)}
            onBlur={() => setDateTouched(true)}
            onKeyUp={(e) => {
              // Erasing the final segment can change validity without
              // changing the empty string exposed by the date control.
              if (e.currentTarget.validity.badInput !== incomplete)
                editInput(e.currentTarget);
            }}
            readOnly={busy}
          />
          {/* Not disabled: each of these stops applying once it is used, and
              a disabled button would drop keyboard focus. */}
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            aria-disabled={busy || draft === today}
            onClick={() => {
              if (!busy && draft !== today) editDate(today);
            }}
          >
            Today
          </button>
          <button className="btn btn-sm btn-primary" aria-disabled={disabled}>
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
      <span
        className={
          clearing ? "tag tag-warn" : draft && !invalid ? "tag tag-ok" : "tag"
        }
      >
        {clearing
          ? "Will clear"
          : leadTime(plan.start_date, !invalid && draft ? draft : saved)}
      </span>
      {dateError && <p className="notice notice-error">{dateError}</p>}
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
            This removes the publication date (
            {saved ? displayFriendlyDate(saved) : "—"}) and the saved staff
            comparison for {label}. The schedule itself will be kept.
          </p>
        </Confirmation>
      )}
      {error && <p className="notice notice-error">{error}</p>}
    </form>
  );
}
