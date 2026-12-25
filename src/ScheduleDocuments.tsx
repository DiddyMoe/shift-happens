import { useEffect, useRef, useState, type ReactNode } from "react";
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
import { localDateOrdinal, parseLocalDate } from "./lib/localDate";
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
import { PhoneCalendarPanel } from "./schedule/PhoneCalendarPanel";
import { PrintBar } from "./schedule/PrintBar";
import { PrintLayouts, type LayoutChoice } from "./schedule/PrintLayouts";
import { PrintPages } from "./schedule/PrintPages";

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

function ExportStudioPane({
  unsavedNotes,
  schedule,
  onReload,
  studioTabs,
  onClose,
  onBusyChange,
}: {
  unsavedNotes: number;
  schedule: Schedule;
  onReload: () => void;
  studioTabs: ReactNode;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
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
  useEffect(() => {
    onBusyChange(busy);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);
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
  const info = pdfPages
    ? `${plural(pdfPages.roster + pdfPages.appendix, "page")}, ${staffCopy ? "Staff PDF" : compactManager ? "Manager summary" : "Manager PDF"}`
    : preview
      ? `${plural(preview.assignment_count, "shift")}, ${staffCopy ? "Staff copy" : "Manager detail"}`
      : "Excel (.xlsx) or PDF";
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
      <PrintBar
        back="Schedule"
        onBack={onClose}
        busy={busy}
        title="Excel & PDF"
        schedule={schedule}
        info={info}
        tabs={studioTabs}
      >
        <button
          ref={exportButton}
          type="button"
          className="btn btn-primary"
          aria-disabled={controlsDisabled || !preview}
          onClick={start}
        >
          {busy ? "Exporting…" : `Export as ${label(format)}…`}
        </button>
      </PrintBar>
      <div className="print-studio-grid">
        <aside
          className="print-studio-rail export-controls"
          aria-label="Export settings"
        >
          <div className="print-studio-rail-body">
            <div className="print-studio-group">
              <span className="out-config-label">Audience &amp; privacy</span>
              <div
                className="segmented print-studio-seg"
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
            <div className="print-studio-group">
              <fieldset
                className="out-formats out-formats-rail"
                disabled={controlsDisabled}
              >
                <legend className="out-config-label">File format</legend>
                {formats.map((f) => (
                  <label key={f.value} className="out-format">
                    <input
                      type="radio"
                      name="studio-export-format"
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
            </div>
            {!staffCopy && format === "pdf" && (
              <div className="print-studio-group">
                <span className="out-config-label">Manager PDF layout</span>
                <div
                  className="segmented print-studio-seg"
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
                      {compact ? "Compact summary" : "Full details"}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <HowItWorks label="About exported files">
              <p>
                Exported files aren&rsquo;t encrypted, so save them in a folder
                only authorized staff can access. Both formats support up to{" "}
                <span className="display">64</span> MB of text.
              </p>
              <p>
                Each export uses the schedule as it is right now. Paid hours use
                clock time with no daylight-saving adjustment.
              </p>
            </HowItWorks>
          </div>
        </aside>
        <div className="print-studio-canvas">
          <div className="export-studio-stage">
            {!staffCopy && <UnsavedNotesNotice count={unsavedNotes} />}
            {changed && !busy && <ScheduleChanged onReload={onReload} />}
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
                    <span className="literal">
                      {w.context.destination_path}
                    </span>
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
            {sample.loading && (
              <p className="status-line">
                {format === "pdf" ? "Counting PDF pages…" : "Loading preview…"}
              </p>
            )}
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
          </div>
        </div>
      </div>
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

export type StudioTab =
  "wall" | "people" | "weekly" | "summary" | "export" | "phone";

const studioTabsList: readonly { id: StudioTab; label: string }[] = [
  { id: "wall", label: "Wall page" },
  { id: "people", label: "Each person" },
  { id: "weekly", label: "Weekly grid" },
  { id: "summary", label: "Summary & log" },
  { id: "export", label: "Excel & PDF" },
  { id: "phone", label: "Phone calendar" },
];

/** Unified 6-tab Output Studio layered over the schedule: Wall page, Each
 * person, Weekly grid, Summary & log, Excel & PDF, and Phone calendar. */
export function PrintDialog({
  unsavedNotes,
  schedule,
  onReload,
  weekStart,
  initialTab = "wall",
  onClose,
}: {
  schedule: Schedule;
  weekStart: Weekday;
  unsavedNotes: number;
  onReload: () => void;
  initialTab?: StudioTab | undefined;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<StudioTab>(initialTab);
  const [exportBusy, setExportBusy] = useState(false);
  const [choice, setChoice] = useState<PagesChoice>(() => ({
    kind: initialTab === "people" ? "people" : "wall",
    weeks: wholeSchedule(schedule),
    range: null,
    paper: "letter",
    week_start: weekStart,
    people: null,
  }));
  // Held here, like the pages' choice, so it lasts until Print is closed.
  const [layout, setLayout] = useState<LayoutChoice>({
    mode: initialTab === "summary" ? "summary" : "wall_grid",
    size: "standard",
  });
  const save = useFileSave<ExportFile>("Export");
  const { busy: pagesBusy, confirmation } = save;
  const busy = pagesBusy || exportBusy;
  const content = useRef<HTMLDivElement>(null);
  useContentPlacement(content, (control) => {
    if (busy) return;
    // The navigation ignores the pointer until this dialog is gone.
    flushSync(onClose);
    control.click();
  });
  function switchTab(next: StudioTab) {
    if (busy || next === tab) return;
    save.clearResult();
    flushSync(() => {
      setTab(next);
      if (next === "wall" || next === "people") {
        setChoice((cur) => ({ ...cur, kind: next }));
      } else if (next === "weekly") {
        setLayout((cur) => ({ ...cur, mode: "wall_grid" }));
      } else if (next === "summary") {
        setLayout((cur) => ({
          ...cur,
          mode: cur.mode === "details" ? "details" : "summary",
        }));
      }
    });
  }
  const studioTabs = (
    <div
      className="segmented studio-tabs"
      role="tablist"
      aria-label="Output format"
    >
      {studioTabsList.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={tab === t.id}
          disabled={busy}
          onClick={() => switchTab(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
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
          {tab === "wall" || tab === "people" ? (
            <PrintPages
              schedule={schedule}
              choice={choice}
              onChoose={(next) => {
                setChoice(next);
                if (next.kind !== tab) setTab(next.kind);
              }}
              save={save}
              studioTabs={studioTabs}
              onReload={onReload}
              onClose={onClose}
            />
          ) : tab === "export" ? (
            <ExportStudioPane
              schedule={schedule}
              unsavedNotes={unsavedNotes}
              onReload={onReload}
              studioTabs={studioTabs}
              onClose={onClose}
              onBusyChange={setExportBusy}
            />
          ) : tab === "phone" ? (
            <>
              <PrintBar
                back="Schedule"
                onBack={onClose}
                busy={busy}
                title="Phone calendar"
                schedule={schedule}
                info="Apple Calendar, Google & Outlook"
                tabs={studioTabs}
              >
                <span className="fine-print">Staff-safe .ics &amp; QR</span>
              </PrintBar>
              <PhoneCalendarPanel
                key={schedule.id + ":" + schedule.revision}
                schedule={schedule}
                onReload={onReload}
                onBusyChange={setExportBusy}
              />
            </>
          ) : (
            <PrintLayouts
              schedule={schedule}
              weekStart={weekStart}
              unsavedNotes={unsavedNotes}
              onReload={onReload}
              choice={layout}
              onChoose={(next) => {
                setLayout(next);
                setTab(next.mode === "wall_grid" ? "weekly" : "summary");
              }}
              pagesPaper={choice.paper}
              onPaper={(paper) => setChoice({ ...choice, paper })}
              back="Schedule"
              studioTabs={studioTabs}
              onBack={onClose}
            />
          )}
        </div>
      </ModalDialog>
      {confirmation && (
        <RecordConfirmation
          title="Replace this existing PDF file?"
          confirmLabel="Replace PDF file"
          danger
          busy={pagesBusy}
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
