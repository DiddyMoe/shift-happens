import { formatLocalTimestamp } from "../lib/fileDetails";
import { slotLabel } from "../lib/board";
import { useDialogDraft } from "../hooks/useWindowDraft";
import { DirtySwitchDialog } from "../RecordControls";
import { useMemo, useState } from "react";
import { Navigate } from "react-router";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { exclusionLabels } from "../lib/generation";
import { editorFindingLabel } from "../lib/editorText";
import {
  planChoiceDetails,
  planLabel,
  scheduleHref,
  type Schedule,
} from "../lib/schedules";
import { moveDate } from "../lib/localDate";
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
const labels: Readonly<Record<string, string>> = {
  ...exclusionLabels,
  source_open: "Already open",
  new_slot: "New destination slot",
  coverage_changed: "Position or shift changed",
};

export function CopyWeek({
  plans,
  onClose,
}: {
  plans: readonly Schedule[];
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
  const source = sources.find((p) => p.id === sourceId) ?? sources[0];
  const [from, setFrom] = useState(source?.start_date ?? "");
  const [start, setStart] = useState(moveDate(from, 7));
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [exceptions, setExceptions] = useState(true);
  const { requestClose, confirmation } = useDialogDraft(
    !createdId &&
      (!!name.trim() ||
        source?.id !== sources[0]?.id ||
        from !== (sources[0]?.start_date ?? "") ||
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
      name: name.trim() || "Week of " + start,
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
  if (createdId) return <Navigate to={scheduleHref(createdId)} />;
  const footer = source ? (
    <div className="cluster" style={{ width: "100%" }}>
      <button
        type="button"
        className={preview ? "btn" : "btn btn-primary"}
        disabled={busy || !from || !start}
        onClick={() => void review(false)}
      >
        {preview ? "Refresh preview" : "Preview week"}
      </button>
      {preview && (
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void review(true)}
        >
          Create draft
        </button>
      )}
      {busy && (
        <span className="summary-line" role="status">
          Checking the new week…
        </span>
      )}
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
          <fieldset disabled={busy} className="review-fields" onChange={reset}>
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
                placeholder={"Week of " + start}
                onChange={(e) => setName(e.target.value)}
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
                  setStart(moveDate(e.target.value, 7));
                }}
              />
              Through {moveDate(from, 6) || "—"}
            </label>
            <label>
              New week starts
              <input
                type="date"
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
              Through {moveDate(start, 6) || "—"}
            </label>
          </fieldset>
          <p className="fine-print">
            Current coverage and rules apply. Unmatched shifts, hard conflicts
            and requested PTO leave slots open. Check neighboring schedules
            before finalizing.
          </p>
          {error && (
            <p className="notice notice-error" role="alert">
              {error}
            </p>
          )}
          {preview && (
            <>
              <div className="cluster">
                <strong>
                  {preview.rows.length - open} copied · {open} open ·{" "}
                  {preview.unmatched} source slots absent from new coverage
                  {preview.extras > 0 &&
                    ` · ${preview.extras} extra ${preview.extras === 1 ? "shift" : "shifts"} not copied`}
                </strong>
                <label>
                  <input
                    type="checkbox"
                    checked={exceptions}
                    onChange={(e) => setExceptions(e.target.checked)}
                  />{" "}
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
                      <td>{r.date}</td>
                      <td>
                        {slotLabel(r.position, r.slot_index, r.required_count)}
                      </td>
                      <td>
                        {r.start.slice(11, 16)}–{r.end.slice(11, 16)}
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
