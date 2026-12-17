import { save } from "@tauri-apps/plugin-dialog";
import { desktopInvoke } from "./ipc";

export type ExportFormat = "xlsx" | "pdf";
export type ExportCell =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "integer"; readonly value: number };
/** Mirrors `ExportDiagnosticCode` in `export_snapshot.rs`. */
export type ExportDiagnosticCode =
  | "legacy_control_replaced"
  | "incomplete_employee_snapshot"
  | "unknown_assigned_employee";
export interface ExportDiagnostic {
  readonly code: ExportDiagnosticCode;
  readonly row: number | null;
  readonly field: string;
}
export interface DetailField {
  readonly label: string;
  readonly value: string;
}
export interface ExportRow {
  readonly detail_key: string;
  readonly print_group?: number;
  readonly cells: readonly ExportCell[];
  readonly compact: readonly string[];
  readonly details: readonly DetailField[];
}
export interface ExportSnapshot {
  readonly compact_manager: boolean;
  readonly pdf_pages: { roster: number; appendix: number } | null;
  readonly assignment_count: number;
  readonly staff_copy: boolean;
  readonly schedule_id: string;
  readonly schedule_name: string;
  readonly start_date: string;
  readonly end_date: string;
  readonly status: "draft" | "final";
  readonly archived_at: string | null;
  readonly revision: number;
  readonly exported_at_utc: string;
  readonly schedule_notes: string;
  readonly rows: readonly ExportRow[];
  readonly diagnostics: readonly ExportDiagnostic[];
  readonly omitted_diagnostic_count: number;
  readonly text_bytes: number;
  readonly xlsx_available: boolean;
}
export interface ExportFile {
  readonly format: ExportFormat;
  readonly destination_path: string;
  readonly file_size_bytes: number;
  readonly schedule_id: string;
  readonly captured_revision: number;
  readonly exported_at_utc: string;
  readonly assignment_count: number;
  readonly diagnostics: readonly ExportDiagnostic[];
  readonly omitted_diagnostic_count: number;
}
export const exportHeaders = [
  "Schedule date",
  "Operational day",
  "Holiday",
  "Holiday set",
  "Coverage",
  "Slot",
  "Position",
  "Shift",
  "Shift time",
  "Actual start",
  "Actual end",
  "Employee",
  "State",
  "Paid minutes",
  "Paid h:mm",
  "Lunch minutes",
  "Locked",
  "Source",
  "Manually edited",
  "Notes",
] as const;
export const compactHeaders = [
  "Date",
  "Day",
  "Holiday",
  "Slot",
  "Position",
  "Shift / time",
  "Actual time",
  "Employee / state",
  "Paid",
  "Flags",
] as const;
export const cellText = (cell: ExportCell | undefined) =>
  cell ? String(cell.value) : "";
export type PrintLayoutMode = "wall_grid" | "summary" | "details";
export const buildPrintDto = (scheduleId: string, mode: PrintLayoutMode) =>
  desktopInvoke<ExportSnapshot>("build_print_dto", {
    request: {
      schedule_id: scheduleId,
      staff_copy: mode === "wall_grid",
      compact_manager: mode === "summary",
    },
  });
export const previewExport = (
  schedule_id: string,
  preview_format: ExportFormat,
  staff_copy: boolean,
  compact_manager: boolean,
) =>
  desktopInvoke<ExportSnapshot>("build_print_dto", {
    request: { schedule_id, preview_format, staff_copy, compact_manager },
  });
export const exportSchedule = (
  scheduleId: string,
  format: ExportFormat,
  destinationPath: string | null,
  staffCopy: boolean,
  compactManager: boolean,
  expectedRevision: number,
  overwriteToken: string | null = null,
) =>
  desktopInvoke<ExportFile>(
    format === "xlsx" ? "export_schedule_xlsx" : "export_schedule_pdf",
    {
      request: {
        schedule_id: scheduleId,
        staff_copy: staffCopy,
        compact_manager: compactManager,
        expected_revision: expectedRevision,
        destination_path: destinationPath,
        overwrite_token: overwriteToken,
      },
    },
  );
/** Keep the audience and extension visible even for long Unicode names. */
function exportFileName(
  format: ExportFormat,
  scheduleName: string,
  audience: "Staff" | "Manager" | "Manager summary",
) {
  const suffix = ` - ${audience}.${format}`;
  const cleaned = [...scheduleName]
    .map((c) => (c < " " || '<>:"/\\|?*'.includes(c) ? " " : c))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  // Windows checks device names before the first dot, even with an extension.
  const reserved =
    /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *\./i;
  let name = reserved.test(cleaned) ? "_" : "";
  for (const c of cleaned) {
    if (name.length + c.length + suffix.length > 255) break;
    name += c;
  }
  return (name.replace(/[. ]+$/, "") || "schedule") + suffix;
}
export const chooseExportDestination = (
  format: ExportFormat,
  scheduleName: string,
  audience: "Staff" | "Manager" | "Manager summary",
) =>
  save({
    title: `Save schedule as ${format === "xlsx" ? "Excel workbook" : "PDF"}`,
    defaultPath: exportFileName(format, scheduleName, audience),
    filters: [
      {
        name: format === "xlsx" ? "Excel workbook" : "PDF document",
        extensions: [format],
      },
    ],
  });
