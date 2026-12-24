import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CopyPath } from "./components/CopyPath";
import { ModalDialog } from "./components/ModalDialog";
import { useAsyncQuery } from "./hooks/useCommandQuery";
import { useContentPlacement } from "./hooks/useContentPlacement";
import { useFileSave } from "./hooks/useFileSave";
import { useScheduleChanged } from "./hooks/useScheduleChanged";
import { useAnnouncement } from "./lib/announce";
import {
  cellText,
  chooseExportDestination,
  compactHeaders,
  exportHeaders,
  exportSchedule,
  previewExport,
  type ExportFile,
  type ExportFormat,
  type ExportSnapshot,
  type PagesChoice,
} from "./lib/exports";
import { formatFileSize, formatLocalTimestamp } from "./lib/fileDetails";
import { focusNearestHeading } from "./lib/focusNearestHeading";
import { readCommandResult, type Weekday } from "./lib/ipc";
import {
  displayLocalDate,
  localDateOrdinal,
  parseLocalDate,
} from "./lib/localDate";
import { PERIOD_WEEKS, type PeriodWeeks } from "./lib/periods";
import type { Schedule } from "./lib/schedules";
import { plural } from "./lib/text";
import {
  Confirmation as RecordConfirmation,
  HowItWorks,
} from "./RecordControls";
import {
  Diagnostics,
  Failure,
  ScheduleChanged,
  UnsavedNotesNotice,
} from "./schedule/OutputNotices";
import { ScheduleStatusTag } from "./schedule/PlanTags";
import { PrintLayouts, type LayoutChoice } from "./schedule/PrintLayouts";
import { PrintPages } from "./schedule/PrintPages";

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
    <div className="export-sample-card">
      <div className="export-col-pills" aria-label="Included columns">
        {columns.map((i) => (
          <span key={i} className="tag">
            {headers[i]}
          </span>
        ))}
      </div>
      <details className="export-sample">
        <summary>
          Show sample rows ({data.rows.length} of {data.assignment_count}{" "}
          shifts)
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
      </details>
      {!data.staff_copy && !data.compact_manager && pdf && data.rows[0] && (
        <details className="export-sample">
          <summary>First shift · additional PDF details</summary>
          <dl className="facts">
            <div>
              <dt>Schedule notes</dt>
              <dd>{data.schedule_notes || "None"}</dd>
            </div>
            {exportHeaders.map((h, i) => (
              <div key={h}>
                <dt>{h}</dt>
                <dd>{cellText(data.rows[0]?.cells[i]) || "—"}</dd>
              </div>
            ))}
            {data.rows[0].details.map((field) => (
              <div key={field.label}>
                <dt>{field.label}</dt>
                <dd>{field.value || "—"}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}

export function ExportDialog({
  unsavedNotes,
  schedule,
  onReload,
  onClose,
}: {
  unsavedNotes: number;
  schedule: Schedule;
  onReload: () => void;
  onClose: () => void;
}) {
  const [format, setFormat] = useState<ExportFormat>("xlsx");
  const [staffCopy, setStaffCopy] = useState(true);
  const [summary, setSummary] = useState(true);
  const compactManager = !staffCopy && format === "pdf" && summary;
  const sample = useAsyncQuery(
    JSON.stringify([
      schedule.id,
      schedule.revision,
      format,
      staffCopy,
      compactManager,
    ]),
    async () => {
      const result = await previewExport(
        schedule.id,
        format,
        staffCopy,
        compactManager,
      );
      if ("error" in result) return { failure: result.error, snapshot: null };
      return { failure: null, snapshot: readCommandResult(result) };
    },
  );
  const save = useFileSave<ExportFile>("Export");
  const { busy, failure, file, confirmation, notice, warnings, clearResult } =
    save;
  const exportButton = useRef<HTMLButtonElement>(null);
  const sampleFailure = sample.currentData?.failure;
  const currentSample = sample.currentData?.snapshot ?? null;
  const changed =
    useScheduleChanged(schedule, currentSample) ||
    failure?.code === "stale_revision";
  const preview = changed ? null : currentSample;
  const controlsDisabled = busy || !!confirmation || changed;
  function start() {
    if (controlsDisabled || !preview) return;
    void save.start(
      () =>
        chooseExportDestination(
          format,
          preview.schedule_name,
          staffCopy ? "Staff" : compactManager ? "Manager summary" : "Manager",
        ),
      (path, token) =>
        exportSchedule(
          schedule.id,
          format,
          path,
          staffCopy,
          compactManager,
          preview.revision,
          token,
        ),
    );
  }
  const label = (f: ExportFormat) => (f === "xlsx" ? "Excel" : "PDF");
  const pdfPages = preview?.pdf_pages;
  useAnnouncement(
    sample.loading
      ? format === "pdf"
        ? "Counting PDF pages…"
        : "Loading preview…"
      : null,
  );
  useAnnouncement(
    pdfPages
      ? `${plural(pdfPages.roster + pdfPages.appendix, "page")}: roster ${pdfPages.roster}${staffCopy ? "" : `, ${compactManager ? "exceptions and notes" : "assignment details"} ${pdfPages.appendix}`}.`
      : null,
  );
  useAnnouncement(sample.error, "assertive");
  useAnnouncement(
    busy ? "Creating and checking the file… Keep this window open." : null,
  );
  const hasNotes =
    warnings.length > 0 ||
    !!file?.diagnostics.length ||
    !!file?.omitted_diagnostic_count;
  useAnnouncement(
    notice && (hasNotes ? `${notice} Review the notes below.` : notice),
  );
  return (
    <>
      <ModalDialog
        portal
        className="dialog out-dialog"
        aria-labelledby="export-title"
        busy={busy}
        onClose={onClose}
      >
        <div className="out-dialog-head">
          <div>
            <h2 id="export-title">Export schedule</h2>
            <Subject schedule={schedule} />
          </div>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busy}
            onClick={onClose}
          >
            Close
          </button>
        </div>
        <div className="out-config-grid">
          <div className="out-config-card">
            <span className="out-config-label">Audience &amp; privacy</span>
            <div
              className="segmented"
              role="group"
              aria-label="Export audience"
            >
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
                  {staff ? "Staff copy" : "Manager detail"}
                </button>
              ))}
            </div>
            <p className="fine-print">
              {staffCopy
                ? "Includes names, shifts and scheduled hours. Omits notes, internal IDs and editing history."
                : compactManager
                  ? "Includes every shift, plus schedule notes, shift notes and open, locked or edited shifts."
                  : format === "pdf"
                    ? "Includes schedule and shift notes, internal IDs and full assignment records."
                    : "Includes the schedule ID, shift notes, coverage and edit flags."}
            </p>
          </div>
          <div className="out-config-card">
            <fieldset className="out-formats" disabled={controlsDisabled}>
              <legend className="out-config-label">File format</legend>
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
                      {f.detail} Up to{" "}
                      <span className="display">{f.limit}</span> rows.
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {!staffCopy && format === "pdf" && (
              <div className="out-pdf-depth">
                <span className="out-config-label">Manager PDF layout</span>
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
              </div>
            )}
          </div>
        </div>
        {!staffCopy && <UnsavedNotesNotice count={unsavedNotes} />}
        {sample.loading && (
          <p>{format === "pdf" ? "Counting PDF pages…" : "Loading preview…"}</p>
        )}
        {changed && !busy && <ScheduleChanged onReload={onReload} />}
        {preview?.pdf_pages && (
          <p className="notice notice-info">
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
        {sampleFailure && !changed && (
          <Failure error={sampleFailure} onRetry={sample.reload} />
        )}
        {sample.error && (
          <p className="notice notice-error">
            {sample.error}{" "}
            <button
              className="btn"
              onClick={(event) => {
                focusNearestHeading(event);
                sample.reload();
              }}
            >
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
          <p className="status-line">
            Creating and checking the file… Keep this window open.
          </p>
        )}
        {notice && <p className="notice notice-info">{notice}</p>}
        {failure && !changed && (
          <Failure
            error={failure}
            onRetry={() => {
              // This button goes with the error, so focus has to move first.
              exportButton.current?.focus();
              start();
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
            ref={exportButton}
            type="button"
            className="btn btn-primary"
            // Stays focusable, so focus is still here after the file picker.
            aria-disabled={controlsDisabled || !preview}
            onClick={start}
          >
            {busy ? "Exporting…" : `Export as ${label(format)}…`}
          </button>
        </div>
      </ModalDialog>
      {confirmation && !changed && (
        <RecordConfirmation
          title={`Replace this existing ${label(format)} file?`}
          confirmLabel={`Replace ${label(format)} file`}
          danger
          busy={busy}
          onConfirm={() => {
            if (preview) void save.confirm();
          }}
          onCancel={save.cancel}
        >
          <p>Schedule: {schedule.name}</p>
          <p className="literal">{confirmation.destination_path}</p>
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

/** The smallest number of weeks that shows the whole schedule. */
function wholeSchedule({ start_date, end_date }: Schedule): PeriodWeeks {
  const start = parseLocalDate(start_date);
  const end = parseLocalDate(end_date);
  const days =
    start.ok && end.ok
      ? localDateOrdinal(end.value) - localDateOrdinal(start.value) + 1
      : 0;
  return PERIOD_WEEKS.find((weeks) => weeks * 7 >= days) ?? 6;
}

/** Print, laid over the schedule as a page of its own. It opens on the page
 * for the wall; the older layouts are one step further. It renders at the
 * document root so print rules can show it without the app shell around it. */
export function PrintDialog({
  unsavedNotes,
  schedule,
  onReload,
  weekStart,
  onExport,
  onClose,
}: {
  schedule: Schedule;
  weekStart: Weekday;
  unsavedNotes: number;
  onReload: () => void;
  onExport: () => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<"pages" | "layouts">("pages");
  const [choice, setChoice] = useState<PagesChoice>(() => ({
    kind: "wall",
    weeks: wholeSchedule(schedule),
    range: null,
    paper: "letter",
    week_start: weekStart,
    people: null,
  }));
  // Held here, like the pages' choice, so it lasts until Print is closed.
  const [layout, setLayout] = useState<LayoutChoice>({
    mode: "wall_grid",
    size: "standard",
  });
  const save = useFileSave<ExportFile>("Export");
  const { busy, confirmation } = save;
  const content = useRef<HTMLDivElement>(null);
  useContentPlacement(content, (control) => {
    if (busy) return;
    // The navigation ignores the pointer until this dialog is gone.
    flushSync(onClose);
    control.click();
  });
  function show(next: "pages" | "layouts") {
    flushSync(() => setView(next));
    // The button that was pressed left with the other view.
    content.current?.closest("dialog")?.focus({ preventScroll: true });
  }
  return (
    <>
      <ModalDialog
        portal
        className="print-dialog print-page"
        aria-labelledby="print-title"
        closedby="closerequest"
        busy={busy}
        onClose={onClose}
      >
        <div ref={content} className="print-page-content">
          {view === "pages" ? (
            <PrintPages
              schedule={schedule}
              choice={choice}
              onChoose={setChoice}
              save={save}
              onReload={onReload}
              onLayouts={() => {
                save.clearResult();
                show("layouts");
              }}
              onExport={onExport}
              onClose={onClose}
            />
          ) : (
            <PrintLayouts
              schedule={schedule}
              weekStart={weekStart}
              unsavedNotes={unsavedNotes}
              onReload={onReload}
              choice={layout}
              onChoose={setLayout}
              pagesPaper={choice.paper}
              onPaper={(paper) => setChoice({ ...choice, paper })}
              back={choice.kind === "wall" ? "Wall page" : "Calendars"}
              onExport={onExport}
              onBack={() => show("pages")}
            />
          )}
        </div>
      </ModalDialog>
      {confirmation && (
        <RecordConfirmation
          title="Replace this existing PDF file?"
          confirmLabel="Replace PDF file"
          danger
          busy={busy}
          onConfirm={() => void save.confirm()}
          onCancel={save.cancel}
        >
          <p>Schedule: {schedule.name}</p>
          <p className="literal">{confirmation.destination_path}</p>
          <p>
            This replaces the existing file once the new PDF passes its checks.
            If the file changes first, you&rsquo;ll be asked to pick it again.
          </p>
        </RecordConfirmation>
      )}
    </>
  );
}
