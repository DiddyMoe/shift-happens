import { useAnnouncement } from "../lib/announce";
import type { ExportDiagnostic } from "../lib/exports";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import type { AppError, ErrorCode } from "../lib/ipc";

/** Names the stored column a diagnostic points at in words a manager knows. */
function fieldLabel(field: string, scheduleLevel: boolean): string {
  const base = field.replace(/_snapshot$/, "");
  if (base === "notes") return scheduleLevel ? "schedule notes" : "shift notes";
  if (base === "name") return "schedule name";
  if (base.startsWith("employee") || base === "assigned_employee_id")
    return "employee name";
  for (const part of ["position", "shift", "holiday", "coverage"]) {
    if (base.startsWith(part)) return `${part} details`;
  }
  return base.endsWith("date") ? "date" : "record details";
}

function diagnosticSummary(d: ExportDiagnostic): string {
  const prefix = d.row ? `Shift ${d.row}: ` : "";
  switch (d.code) {
    case "legacy_control_replaced":
      return `${prefix}Unprintable characters in the ${fieldLabel(d.field, d.row === null)} appear as [U+…] markers.`;
    case "incomplete_employee_snapshot":
      return `${prefix}The saved employee name was incomplete, so the current name is shown.`;
    case "unknown_assigned_employee":
      return `${prefix}The assigned employee couldn’t be found and is shown as “Unknown employee”.`;
  }
}

/** Text the file shows differently from the saved schedule. */
export function Diagnostics({
  values,
  omitted,
}: {
  values: readonly ExportDiagnostic[];
  omitted: number;
}) {
  if (!values.length && !omitted) return null;
  return (
    <div className="notice notice-warn export-controls">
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

/** Caused by the schedule's own text or size, so they fail the same each time. */
const lasting: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "pdf_text_not_renderable",
  "xlsx_text_limit_exceeded",
  "export_too_large_for_format",
  "export_text_budget_exceeded",
]);

/** Why a preview or a file could not be made. */
export function Failure({
  error,
  onRetry,
  retryLabel = "Try again",
}: {
  error: AppError;
  /** Runs the failed read or export again. Offered unless that can't help. */
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const context = error.context;
  const detail = context.diagnostics;
  const alternative =
    typeof detail === "object" &&
    detail !== null &&
    "xlsx_alternative" in detail &&
    detail.xlsx_alternative === true;
  useAnnouncement(error.message, "assertive", error);
  return (
    <div className="notice notice-error export-controls">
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
      {onRetry && !lasting.has(error.code) && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={(event) => {
            focusNearestHeading(event);
            onRetry();
          }}
        >
          {retryLabel}
        </button>
      )}
    </div>
  );
}

export function UnsavedNotesNotice({ count }: { count: number }) {
  if (!count) return null;
  return (
    <p className="notice notice-warn export-controls">
      {count === 1
        ? "One shift has unsaved notes."
        : `${count} shifts have unsaved notes.`}{" "}
      This copy uses the last saved text. Save your changes on each shift to
      include them.
    </p>
  );
}

const scheduleChangedText =
  "The schedule changed. Reload it to review the latest shifts before sharing.";

export function ScheduleChanged({ onReload }: { onReload: () => void }) {
  useAnnouncement(scheduleChangedText, "assertive");
  return (
    <div className="notice notice-error export-controls">
      <p>{scheduleChangedText}</p>
      <button type="button" className="btn btn-sm" onClick={onReload}>
        Reload schedule
      </button>
    </div>
  );
}
