import { formatLocalTimestamp } from "../lib/fileDetails";
import { slotLabel } from "../lib/board";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useDialogDraft } from "../hooks/useWindowDraft";
import { DirtySwitchDialog } from "../RecordControls";
import { useMemo, useRef, useState } from "react";
import { useAnnouncement } from "../lib/announce";
import { clockAt } from "../lib/handoffWeeks";
import { plural } from "../lib/text";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { exclusionLabels } from "../lib/generation";
import { editorFindingLabel } from "../lib/editorText";
import { planChoiceDetails, type Schedule } from "../lib/schedules";
import {
  displayLocalDate,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { weekdayNames } from "../lib/calendar";
import { planLabel } from "../year/yearPlan";
import { OpenCreated } from "./OpenCreated";
import { ReviewDialog, ReviewTable } from "./ReviewDialog";

interface Decision {
  date: string;
  position: string;
  slot_index: number;
  required_count: number;
  start: string;
  end: string;
  employee: string | null;
  copy_as: string | null;
  copied: boolean;
  reasons: string[];
}
interface Preview {
  token: string;
  rows: Decision[];
  unmatched: number;
  extras: number;
}
const isException = (row: Decision) => !!row.copy_as || row.reasons.length > 0;
function weekdayOf(date: string) {
  const parsed = parseLocalDate(date);
  return parsed.ok ? localWeekday(parsed.value) : null;
}
const labels: Readonly<Record<string, string>> = {
  ...exclusionLabels,
  source_open: "Already open",
  new_slot: "New destination slot",
  coverage_changed: "Position or shift changed",
};

export function CopyWeek({
  plans,
  openId,
  onCreated,
  onClose,
}: {
  plans: readonly Schedule[];
  /** The schedule open behind the dialog, copied from unless another is chosen. */
  openId?: string | undefined;
  onCreated?: (() => void) | undefined;
  onClose: () => void;
}) {
  const [createdId, setCreatedId] = useState("");
  const sources = useMemo(() => {
    const details = planChoiceDetails(plans);
    return plans
      .filter((p) => moveDate(p.end_date, -6) >= p.start_date)
      .map((p) => ({
        ...p,
        label: `${planLabel(p)} · ${p.status === "final" ? "Final" : "Draft"} · ${details.get(p.id) ?? formatLocalTimestamp(p.created_at)}`,
      }));
  }, [plans]);
  const [sourceId, setSourceId] = useState("");
  const first = sources.find((p) => p.id === openId) ?? sources[0];
  const source = sources.find((p) => p.id === sourceId) ?? first;
  const [from, setFrom] = useState(source?.start_date ?? "");
  const [start, setStart] = useState(moveDate(from, 7));
  const [name, setName] = useState("");
  const defaultName = start
    ? "Week of " + displayLocalDate(start)
    : "New draft";
  const [busy, setBusy] = useState(false);
  const [startTouched, setStartTouched] = useState(false);
  const [startEdited, setStartEdited] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [exceptions, setExceptions] = useState(true);
  const previewButton = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const { requestClose, confirmation } = useDialogDraft(
    !createdId &&
      (!!name.trim() ||
        source?.id !== first?.id ||
        from !== (first?.start_date ?? "") ||
        start !== moveDate(from, 7)),
    "the week copy",
    onClose,
  );
  function reset() {
    setError("");
    setPreview(null);
  }
  async function review(save: boolean) {
    if (busy || !source) return;
    const request = {
      source_id: source.id,
      source_revision: source.revision,
      source_start: from,
      destination_start: start,
      name: name.trim() || defaultName,
    };
    setBusy(true);
    setError("");
    try {
      if (save && preview) {
        const plan = readCommandResult(
          await desktopInvoke<Schedule>("create_week_copy", {
            request: { request, token: preview.token },
          }),
        );
        // Retire the draft before the router checks for unsaved edits.
        setCreatedId(plan.id);
        onCreated?.();
      } else {
        const result = readCommandResult(
          await desktopInvoke<Preview>("preview_week_copy", { request }),
        );
        setPreview(result);
        setExceptions(result.rows.some(isException));
      }
    } catch (e) {
      setError(errorText(e));
      setPreview(null);
      // Create goes away with the preview.
      if (save) focusAfterRender(() => previewButton.current);
    } finally {
      setBusy(false);
    }
  }
  const open = useMemo(
    () => preview?.rows.reduce((n, row) => (row.copied ? n : n + 1), 0) ?? 0,
    [preview],
  );
  const shown = useMemo(
    () =>
      (exceptions ? preview?.rows.filter(isException) : preview?.rows) ?? [],
    [preview, exceptions],
  );
  // The copy rejects a new week that starts on another weekday.
  const fromWeekday = weekdayOf(from);
  const startWeekday = weekdayOf(start);
  const weekdayMismatch =
    fromWeekday !== null &&
    startWeekday !== null &&
    fromWeekday !== startWeekday;
  useAnnouncement(busy ? "Checking the new week…" : null);
  useAnnouncement(error || null, "assertive");
  // Announced once the date is left, as other field errors are.
  useAnnouncement(
    startTouched && weekdayMismatch
      ? `The copied days start on a ${weekdayNames[fromWeekday]}. Start the new week on a ${weekdayNames[fromWeekday]} too.`
      : null,
  );
  useAnnouncement(
    preview
      ? [
          `${preview.rows.length - open} copied`,
          `${open} left open`,
          plural(preview.unmatched, "unmatched slot"),
          preview.extras > 0
            ? `${plural(preview.extras, "extra shift")} skipped`
            : "",
        ]
          .filter(Boolean)
          .join(", ") + "."
      : null,
    "polite",
    preview,
  );
  if (createdId) return <OpenCreated id={createdId} onClose={onClose} />;
  const footer = source ? (
    <div className="cluster" style={{ width: "100%" }}>
      {/* Both stay focusable while they work, so focus is not lost. */}
      <button
        ref={previewButton}
        type="button"
        className={preview ? "btn" : "btn btn-primary"}
        disabled={!from || !start || weekdayMismatch}
        aria-disabled={busy}
        onClick={() => void review(false)}
      >
        {preview ? "Refresh preview" : "Preview week"}
      </button>
      {preview && (
        <button
          type="button"
          className="btn btn-primary"
          aria-disabled={busy}
          onClick={() => void review(true)}
        >
          Create draft
        </button>
      )}
      {busy && <span className="summary-line">Checking the new week…</span>}
    </div>
  ) : undefined;
  return (
    <ReviewDialog
      title="Copy a week"
      busy={busy}
      footer={footer}
      onClose={requestClose}
    >
      {confirmation && <DirtySwitchDialog {...confirmation} />}
      {!source ? (
        <p>A source schedule must span at least seven days.</p>
      ) : (
        <>
          <p>
            Reuse seven days of assignments in a new draft. Start on the same
            weekday. Notes, locks and time-off records stay behind. The current
            schedule stays selected.
          </p>
          <fieldset disabled={busy} className="review-fields">
            <label>
              Source schedule
              <select
                value={source.id}
                onChange={(e) => {
                  const next = sources.find((p) => p.id === e.target.value);
                  if (next) {
                    setSourceId(next.id);
                    setFrom(next.start_date);
                    setStart(moveDate(next.start_date, 7));
                    setStartEdited(false);
                    reset();
                  }
                }}
              >
                {sources.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              New draft name
              <input
                value={name}
                placeholder={defaultName}
                onChange={(e) => {
                  setName(e.target.value);
                  reset();
                }}
              />
            </label>
            <label>
              Copy from
              <input
                type="date"
                min={source.start_date}
                max={moveDate(source.end_date, -6)}
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  if (!startEdited) setStart(moveDate(e.target.value, 7));
                  reset();
                }}
              />
              <span className="field-help">
                Through{" "}
                {moveDate(from, 6) ? displayLocalDate(moveDate(from, 6)) : "—"}
              </span>
            </label>
            <label>
              New week starts
              <input
                type="date"
                value={start}
                onChange={(e) => {
                  setStart(e.target.value);
                  setStartEdited(true);
                  reset();
                }}
                onBlur={() => setStartTouched(true)}
              />
              <span className="field-help">
                Through{" "}
                {moveDate(start, 6)
                  ? displayLocalDate(moveDate(start, 6))
                  : "—"}
              </span>
            </label>
          </fieldset>
          <p className="fine-print">
            Current coverage and rules apply. Unmatched shifts, hard conflicts
            and requested PTO leave slots open. Check neighboring schedules
            before finalizing.
          </p>
          {weekdayMismatch &&
            (() => {
              const delta = (fromWeekday - startWeekday + 7) % 7;
              const snapped = moveDate(start, delta);
              return (
                <div className="notice notice-warn cluster">
                  <span>
                    The copied days start on a{" "}
                    <strong>{weekdayNames[fromWeekday]}</strong>. Start the new
                    week on a {weekdayNames[fromWeekday]} too.
                  </span>
                  {snapped && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setStart(snapped);
                        setStartEdited(true);
                        reset();
                      }}
                    >
                      Snap to {weekdayNames[fromWeekday]} (
                      {displayLocalDate(snapped)})
                    </button>
                  )}
                </div>
              );
            })()}
          {error && <p className="notice notice-error">{error}</p>}
          {preview && (
            <>
              <div className="kpi-strip" role="group" aria-label="Copy summary">
                <div className="kpi-tile">
                  <span className="kpi-label">Copied</span>
                  <strong className="kpi-value is-ok">
                    {preview.rows.length - open}
                  </strong>
                </div>
                <div className="kpi-tile">
                  <span className="kpi-label">Left open</span>
                  <strong className={`kpi-value${open > 0 ? " is-warn" : ""}`}>
                    {open}
                  </strong>
                </div>
                <div className="kpi-tile">
                  <span className="kpi-label">Unmatched slots</span>
                  <strong className="kpi-value">{preview.unmatched}</strong>
                </div>
                {preview.extras > 0 && (
                  <div className="kpi-tile">
                    <span className="kpi-label">Extra shifts skipped</span>
                    <strong className="kpi-value">{preview.extras}</strong>
                  </div>
                )}
              </div>
              <div
                className="cluster"
                style={{ justifyContent: "space-between" }}
              >
                <span className="fine-print">
                  {shown.length} {shown.length === 1 ? "row" : "rows"} shown
                </span>
                <label className="choice-line">
                  <input
                    type="checkbox"
                    checked={exceptions}
                    onChange={(e) => setExceptions(e.target.checked)}
                  />
                  Exceptions only
                </label>
              </div>
              {shown.length ? (
                <ReviewTable
                  key={String(exceptions)}
                  headers={[
                    "Date",
                    "Position",
                    "Actual time",
                    "Source employee",
                    "Decision",
                  ]}
                  rows={shown}
                  render={(r) => (
                    <>
                      <td>{displayLocalDate(r.date)}</td>
                      <td>
                        {slotLabel(r.position, r.slot_index, r.required_count)}
                      </td>
                      <td>
                        {clockAt(r.start)}–{clockAt(r.end)}
                        {r.start.slice(0, 10) !== r.date
                          ? " · starts next day"
                          : r.end.slice(0, 10) !== r.date
                            ? " · overnight"
                            : ""}
                      </td>
                      <td>{r.employee ?? "—"}</td>
                      <td>
                        <span
                          className={
                            r.copied && !r.copy_as
                              ? "tag tag-ok"
                              : "tag tag-warn"
                          }
                        >
                          {r.copy_as
                            ? `Copy as ${r.copy_as}`
                            : r.copied
                              ? "Copy"
                              : "Leave open"}
                        </span>
                        {r.reasons.map((reason) => (
                          <div key={reason} className="field-help">
                            {labels[reason] ?? editorFindingLabel(reason)}
                          </div>
                        ))}
                      </td>
                    </>
                  )}
                />
              ) : (
                <p>No exceptions.</p>
              )}
            </>
          )}
        </>
      )}
    </ReviewDialog>
  );
}
