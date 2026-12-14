import { PrintPreview } from "./schedule/PrintPreview";
import { displayLocalDate } from "./lib/localDate";
import { onAppEvent } from "./lib/appEvents";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ModalDialog } from "./components/ModalDialog";
import {
  Confirmation as RecordConfirmation,
  HowItWorks,
} from "./RecordControls";
import { ScheduleStatusTag } from "./schedule/PlanTags";
import { useAsyncQuery, useCommandQuery } from "./hooks/useCommandQuery";
import {
  buildPrintDto,
  type PrintLayoutMode,
  cellText,
  chooseExportDestination,
  compactHeaders,
  exportHeaders,
  exportSchedule,
  previewExport,
  type ExportDiagnostic,
  type ExportFile,
  type ExportFormat,
  type ExportSnapshot,
} from "./lib/exports";
import {
  unreachableResult,
  type AppError,
  type CommandResult,
  type Weekday,
} from "./lib/ipc";
import type { Schedule } from "./lib/schedules";
import { CopyPath } from "./components/CopyPath";
import { formatFileSize, formatLocalTimestamp } from "./lib/fileDetails";

interface Confirmation {
  scheduleId: string;
  format: ExportFormat;
  path: string;
  token: string;
}
function diagnosticSummary(d: ExportDiagnostic): string {
  const prefix = d.row ? `Shift ${d.row}: ` : "";
  if (d.code === "formula_prefix_escaped") {
    return `${prefix}Leading spreadsheet symbol in ${d.field} was formatted as plain text for safety.`;
  }
  if (d.code === "text_truncated") {
    return `${prefix}Long text in ${d.field} was shortened to fit the file format.`;
  }
  return `${prefix}${d.field} (${d.code.replaceAll("_", " ")}).`;
}

function Diagnostics({
  values,
  omitted,
}: {
  values: readonly ExportDiagnostic[];
  omitted: number;
}) {
  if (!values.length && !omitted) return null;
  return (
    <div className="notice notice-warn export-controls" role="status">
      <p>Export formatting notes (your saved schedule was not changed):</p>
      <ul className="bullets">
        {values.map((d, i) => (
          <li key={i}>{diagnosticSummary(d)}</li>
        ))}
      </ul>
      {omitted > 0 && <p>{omitted} additional notes not shown.</p>}
    </div>
  );
}
function Failure({
  error,
  onRetry,
}: {
  error: AppError;
  /** Offered for a read that can simply run again. */
  onRetry?: () => void;
}) {
  const context = error.context;
  const detail = context.diagnostics;
  const alternative =
    typeof detail === "object" &&
    detail !== null &&
    "xlsx_alternative" in detail &&
    detail.xlsx_alternative === true;
  return (
    <div className="notice notice-error export-controls" role="alert">
      <p>{error.message}</p>
      {context.observed_count !== undefined && (
        <p>
          Found:{" "}
          <span className="display">
            {context.observed_count.toLocaleString()}
          </span>
          ; limit:{" "}
          <span className="display">{context.limit?.toLocaleString()}</span>
        </p>
      )}
      {alternative && (
        <p>
          This schedule fits within Excel&rsquo;s limits. Export as an Excel
          workbook to keep all text as entered.
        </p>
      )}
      {error.code === "pdf_text_not_renderable" && (
        <p>
          PDF only supports Latin letters and common punctuation. Use Excel for
          other scripts or special characters.
        </p>
      )}
      {context.destination_path && (
        <p className="literal">{context.destination_path}</p>
      )}
      {context.publication_state && (
        <p>File status: {context.publication_state.replaceAll("_", " ")}</p>
      )}
      {context.recovery_path && (
        <p>
          Previous file saved at:{" "}
          <span className="literal">{context.recovery_path}</span>
        </p>
      )}
      {context.cleanup_warnings?.map((w, i) => (
        <p key={i}>
          {w.message}{" "}
          <span className="literal">{w.context.destination_path}</span>
        </p>
      ))}
      {onRetry && (
        <button type="button" className="btn btn-sm" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** A modal opened from a schedule's action row. It renders at the document
 * root so print rules can show it without the app shell around it. */
function Subject({ schedule }: { schedule: Schedule }) {
  return (
    <p className="out-subject">
      <strong>{schedule.name}</strong>
      <span className="display">
        {displayLocalDate(schedule.start_date)} to{" "}
        {displayLocalDate(schedule.end_date)}
      </span>
      <ScheduleStatusTag schedule={schedule} />
    </p>
  );
}

const formats: readonly {
  value: ExportFormat;
  title: string;
  detail: string;
  limit: string;
}[] = [
  {
    value: "xlsx",
    title: "Excel workbook (.xlsx)",
    detail: "Keeps every character exactly as entered.",
    limit: "100,000",
  },
  {
    value: "pdf",
    title: "PDF document (.pdf)",
    detail:
      "Latin letters and common punctuation only. Use Excel for other scripts.",
    limit: "10,000",
  },
];

function ExportSample({
  data,
  format,
}: {
  data: ExportSnapshot;
  format: ExportFormat;
}) {
  const pdf = format === "pdf";
  const headers = pdf ? compactHeaders : exportHeaders;
  const columns = headers
    .map((_, i) => i)
    .filter(
      (i) => !data.staff_copy || (pdf ? i < 9 : i < 16 && i !== 3 && i !== 4),
    );
  return (
    <details open className="export-sample">
      <summary>
        Preview · {data.rows.length} of {data.assignment_count} shifts
      </summary>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              {columns.map((i) => (
                <th key={i}>{headers[i]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, n) => (
              <tr key={n}>
                {columns.map((i) => (
                  <td key={i}>{pdf ? r.compact[i] : cellText(r.cells[i])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!data.staff_copy && !data.compact_manager && pdf && data.rows[0] && (
        <details>
          <summary>First shift · additional PDF details</summary>
          <p>Schedule notes · {data.schedule_notes || "None"}</p>
          {exportHeaders.map((h, i) => (
            <p key={h}>
              {h} · {cellText(data.rows[0]?.cells[i]) || "—"}
            </p>
          ))}
          {data.rows[0].details.map((field) => (
            <p key={field.label}>
              {field.label} · {field.value || "—"}
            </p>
          ))}
        </details>
      )}
    </details>
  );
}

function UnsavedNotesNotice({ count }: { count: number }) {
  if (!count) return null;
  return (
    <p className="notice notice-warn export-controls" role="status">
      {count === 1
        ? "One shift has unsaved notes."
        : `${count} shifts have unsaved notes.`}{" "}
      This copy uses the last saved text. Save your changes on each shift to
      include them.
    </p>
  );
}

// Each dialog is keyed by schedule and revision. Invalidate an already-open
// document as soon as a save lands, even while the board is still reloading.
function useScheduleChanged(
  schedule: Schedule,
  snapshot: ExportSnapshot | null,
) {
  const [saved, setSaved] = useState(false);
  useEffect(
    () =>
      onAppEvent("operation", (event) => {
        if (
          event.status === "success" &&
          event.changesRecords &&
          event.id === schedule.id &&
          event.command !== "set_current_schedule"
        )
          setSaved(true);
      }),
    [schedule.id],
  );
  return (
    saved || (snapshot !== null && snapshot.revision !== schedule.revision)
  );
}

function ScheduleChanged({ onReload }: { onReload: () => void }) {
  return (
    <div className="notice notice-error export-controls" role="alert">
      <p>
        The schedule changed. Reload it to review the latest shifts before
        sharing.
      </p>
      <button type="button" className="btn btn-sm" onClick={onReload}>
        Reload schedule
      </button>
    </div>
  );
}

export function ExportDialog({
  unsavedNotes,
  managerPdf,
  schedule,
  onReload,
  onClose,
}: {
  unsavedNotes: number;
  managerPdf: boolean;
  schedule: Schedule;
  onReload: () => void;
  onClose: () => void;
}) {
  const [format, setFormat] = useState<ExportFormat>(
    managerPdf ? "pdf" : "xlsx",
  );
  const [staffCopy, setStaffCopy] = useState(!managerPdf);
  const [summary, setSummary] = useState(true);
  const compactManager = !staffCopy && format === "pdf" && summary;
  const sample = useCommandQuery(
    JSON.stringify([
      schedule.id,
      schedule.revision,
      format,
      staffCopy,
      compactManager,
    ]),
    () => previewExport(schedule.id, format, staffCopy, compactManager),
  );
  const [failure, setFailure] = useState<AppError | null>(null);
  const currentSample = sample.currentData;
  const changed =
    useScheduleChanged(schedule, currentSample) ||
    failure?.code === "stale_revision";
  const preview = changed ? null : currentSample;
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<readonly AppError[]>([]);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [file, setFile] = useState<ExportFile | null>(null);
  function clearResult() {
    setFile(null);
    setFailure(null);
    setNotice(null);
    setWarnings([]);
  }
  // Results that arrive after the dialog closes are discarded.
  const sequence = useRef(0);
  useLayoutEffect(() => {
    sequence.current += 1;
    return () => {
      sequence.current += 1;
    };
  }, []);
  function showResult(
    result: CommandResult<ExportFile>,
    scheduleId: string,
    format: ExportFormat,
  ) {
    setConfirmation(null);
    switch (result.status) {
      case "success":
        setFile(result.data);
        setWarnings(result.warnings ?? []);
        setNotice("Export saved and verified.");
        break;
      case "requires_overwrite":
        setConfirmation({
          scheduleId,
          format,
          path: result.destination_path,
          token: result.overwrite_token,
        });
        break;
      case "canceled":
        setNotice("Export canceled. No file was written.");
        break;
      case "failure":
      case "blocked":
      case "validation_error":
      case "stale_revision":
        setFailure(result.error);
        break;
      case "no_change":
      case "requires_confirmation":
        setNotice(
          "Something unexpected happened. Check the destination folder before trying again.",
        );
        break;
      default:
        unreachableResult(result);
    }
  }
  async function start(format: ExportFormat, confirmed?: Confirmation) {
    if (active.current || !preview) return;
    const serial = sequence.current;
    active.current = true;
    setBusy(true);
    clearResult();
    const id = confirmed?.scheduleId ?? schedule.id;
    try {
      const path =
        confirmed?.path ??
        (await chooseExportDestination(
          format,
          preview.schedule_name,
          staffCopy ? "Staff" : compactManager ? "Manager summary" : "Manager",
        ));
      if (sequence.current !== serial) return;
      const result = await exportSchedule(
        id,
        format,
        path,
        staffCopy,
        compactManager,
        preview.revision,
        confirmed?.token ?? null,
      );
      if (sequence.current === serial) showResult(result, id, format);
    } catch {
      if (sequence.current !== serial) return;
      setConfirmation(null);
      setNotice(
        "Shift Happens didn't get a response from the export. Check the destination folder before trying again.",
      );
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  const controlsDisabled = busy || !!confirmation || changed;
  const label = (f: ExportFormat) => (f === "xlsx" ? "Excel" : "PDF");
  return (
    <>
      <ModalDialog
        portal
        className="dialog out-dialog export-audience"
        aria-labelledby="export-title"
        busy={busy}
        onClose={onClose}
      >
        <h2 id="export-title">Export schedule</h2>
        <Subject schedule={schedule} />
        <div className="segmented" role="group" aria-label="Export audience">
          {[true, false].map((staff) => (
            <button
              key={String(staff)}
              type="button"
              disabled={controlsDisabled}
              aria-pressed={staffCopy === staff}
              onClick={() => {
                setStaffCopy(staff);
                clearResult();
              }}
            >
              {staff ? "Staff copy" : "Manager"}
            </button>
          ))}
        </div>
        <p className="fine-print">
          {staffCopy
            ? "Includes names, shifts and scheduled hours. Omits notes, internal IDs and editing history."
            : compactManager
              ? "Includes every shift, plus schedule notes, shift notes and a list of open, locked or manually edited shifts."
              : format === "pdf"
                ? "Includes schedule and shift notes, internal IDs and detailed assignment records."
                : "Includes the schedule ID, shift notes, coverage and edit flags."}
        </p>
        {!staffCopy && <UnsavedNotesNotice count={unsavedNotes} />}
        <fieldset className="out-formats" disabled={controlsDisabled}>
          <legend>Format</legend>
          {formats.map((f) => (
            <label key={f.value} className="out-format">
              <input
                type="radio"
                name="export-format"
                value={f.value}
                checked={format === f.value}
                onChange={() => {
                  setFormat(f.value);
                  clearResult();
                }}
              />
              <span>
                <span className="out-format-title">{f.title}</span>
                <span className="out-format-detail">
                  {f.detail} Up to <span className="display">{f.limit}</span>{" "}
                  rows.
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        {!staffCopy && format === "pdf" && (
          <div
            className="segmented"
            role="group"
            aria-label="Manager PDF layout"
          >
            {[true, false].map((compact) => (
              <button
                key={String(compact)}
                type="button"
                disabled={controlsDisabled}
                aria-pressed={summary === compact}
                onClick={() => {
                  setSummary(compact);
                  clearResult();
                }}
              >
                {compact ? "Compact summary" : "Full assignment details"}
              </button>
            ))}
          </div>
        )}
        {sample.loading && (
          <p role="status">
            {format === "pdf" ? "Counting PDF pages…" : "Loading preview…"}
          </p>
        )}
        {changed && !busy && <ScheduleChanged onReload={onReload} />}
        {preview?.pdf_pages && (
          <p className="notice notice-info" role="status">
            <strong>
              {preview.pdf_pages.roster + preview.pdf_pages.appendix}{" "}
              {preview.pdf_pages.roster + preview.pdf_pages.appendix === 1
                ? "page"
                : "pages"}
            </strong>
            {" · "}
            Roster {preview.pdf_pages.roster}
            {!staffCopy &&
              ` · ${compactManager ? "Exceptions and notes" : "Assignment details"} ${preview.pdf_pages.appendix}`}
          </p>
        )}
        {sample.error && (
          <p className="notice notice-error" role="alert">
            {sample.error}{" "}
            <button className="btn" onClick={sample.reload}>
              Retry
            </button>
          </p>
        )}
        {preview && <ExportSample data={preview} format={format} />}
        <HowItWorks label="About exported files">
          <p>
            Exported files aren&rsquo;t encrypted, so save them in a folder only
            authorized staff can access. Both formats support up to{" "}
            <span className="display">64</span> MB of text.
          </p>
          <p>
            Each export uses the schedule as it is right now. Paid hours use
            clock time with no daylight-saving adjustment.
          </p>
        </HowItWorks>
        {busy && (
          <p className="status-line" role="status">
            Creating and checking the file… Keep this window open.
          </p>
        )}
        {notice && (
          <p className="notice notice-info" role="status">
            {notice}
          </p>
        )}
        {failure && !changed && (
          <Failure
            error={failure}
            onRetry={() => {
              setFailure(null);
              sample.reload();
            }}
          />
        )}
        {warnings.length > 0 && (
          <div className="notice notice-warn">
            {warnings.map((w, i) => (
              <p key={i}>
                {w.message}{" "}
                <span className="literal">{w.context.destination_path}</span>
              </p>
            ))}
          </div>
        )}
        {file && (
          <div className="out-result">
            <div className="cluster">
              <h3>{label(file.format)} file saved</h3>
              <CopyPath path={file.destination_path} />
            </div>
            <dl className="facts">
              <dt>File</dt>
              <dd className="literal">{file.destination_path}</dd>
              <dt>Size</dt>
              <dd>{formatFileSize(file.file_size_bytes)}</dd>
              <dt>Shifts</dt>
              <dd className="display">
                {file.assignment_count.toLocaleString()}
              </dd>
              <dt>Saved</dt>
              <dd>{formatLocalTimestamp(file.exported_at_utc)}</dd>
            </dl>
            <Diagnostics
              values={file.diagnostics}
              omitted={file.omitted_diagnostic_count}
            />
          </div>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={onClose}
          >
            {file ? "Done" : "Cancel"}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={controlsDisabled || !preview}
            onClick={() => void start(format)}
          >
            {busy ? "Exporting…" : `Export as ${label(format)}…`}
          </button>
        </div>
      </ModalDialog>
      {confirmation && !changed && (
        <RecordConfirmation
          title={`Replace this existing ${label(confirmation.format)} file?`}
          confirmLabel={`Replace ${label(confirmation.format)} file`}
          danger
          busy={busy}
          onConfirm={() => void start(confirmation.format, confirmation)}
          onCancel={() => {
            setConfirmation(null);
            setNotice("Export canceled. No file was written.");
          }}
        >
          <p>Schedule: {schedule.name}</p>
          <p className="literal">{confirmation.path}</p>
          <p>
            This replaces the existing file once the new export passes its
            checks. If the file changes first, you&rsquo;ll be asked to pick it
            again.
          </p>
        </RecordConfirmation>
      )}
    </>
  );
}

export function PrintDialog({
  unsavedNotes,
  schedule,
  onReload,
  weekStart,
  onManagerPdf,
  onClose,
}: {
  schedule: Schedule;
  weekStart: Weekday;
  unsavedNotes: number;
  onReload: () => void;
  onManagerPdf: () => void;
  onClose: () => void;
}) {
  const [layoutMode, setLayoutMode] = useState<PrintLayoutMode>("wall_grid");
  const {
    currentData,
    loading,
    error: notice,
    reload: retry,
  } = useAsyncQuery(
    JSON.stringify([schedule.id, schedule.revision, layoutMode]),
    async () => {
      const result = await buildPrintDto(schedule.id, layoutMode);
      if ("error" in result) return { failure: result.error, snapshot: null };
      if (result.status !== "success")
        throw new Error("Print preview could not be loaded.");
      // Keep the DOM bounded even when the desktop response is unexpected.
      if (result.data.rows.length > 10_000)
        throw new Error("The print preview exceeds its row limit.");
      return { failure: null, snapshot: result.data };
    },
  );
  const failure = currentData?.failure;
  const snapshot = currentData?.snapshot ?? null;
  const changed = useScheduleChanged(schedule, snapshot);
  const preview = changed ? null : snapshot;
  return (
    <ModalDialog
      portal
      className="print-dialog"
      aria-labelledby="print-title"
      busy={false}
      onClose={onClose}
    >
      <div className="print-dialog-bar">
        <div>
          <h2 id="print-title">Print preview</h2>
          <Subject schedule={schedule} />
        </div>
        <div className="cluster">
          <div className="segmented" role="group" aria-label="Print layout">
            <button
              type="button"
              aria-pressed={layoutMode === "wall_grid"}
              onClick={() => setLayoutMode("wall_grid")}
            >
              Staff copy · Wall grid
            </button>
            <button
              type="button"
              aria-pressed={layoutMode === "summary"}
              onClick={() => setLayoutMode("summary")}
            >
              Summary table
            </button>
            <button
              type="button"
              aria-pressed={layoutMode === "details"}
              onClick={() => setLayoutMode("details")}
            >
              Manager detail · Full shift log
            </button>
          </div>
          <button type="button" className="btn" onClick={onManagerPdf}>
            Manager PDF & page count…
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!preview}
            onClick={() => window.print()}
          >
            Print…
          </button>
        </div>
      </div>
      <div className="print-dialog-body">
        {layoutMode === "details" && (
          <UnsavedNotesNotice count={unsavedNotes} />
        )}
        {loading && (
          <p className="status-line" role="status">
            Preparing print preview…
          </p>
        )}
        {changed && <ScheduleChanged onReload={onReload} />}
        {failure && <Failure error={failure} onRetry={retry} />}
        {notice && (
          <div className="notice notice-error export-controls" role="alert">
            <p>{notice}</p>
            <button type="button" className="btn btn-sm" onClick={retry}>
              Try again
            </button>
          </div>
        )}
        {preview && (
          <>
            <Diagnostics
              values={preview.diagnostics}
              omitted={preview.omitted_diagnostic_count}
            />
            <PrintPreview
              snapshot={preview}
              mode={layoutMode}
              weekStart={weekStart}
            />
          </>
        )}
      </div>
    </ModalDialog>
  );
}
