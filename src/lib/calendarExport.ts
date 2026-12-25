import { save } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@tauri-apps/api/core";
import { desktopInvoke } from "./ipc";
import { positionLabel } from "./board";
import type { Assignment, Schedule } from "./schedules";

export type CalendarTarget = "apple" | "standard";

export interface TextExportFile {
  readonly destination_path: string;
  readonly file_size_bytes: number;
}

function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Formats "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD HH:MM:SS" into "YYYYMMDDTHHMMSS". */
function icsLocalStamp(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  const ymd = digits.slice(0, 8).padEnd(8, "0");
  const hms = digits.slice(8, 14).padEnd(6, "0");
  return `${ymd}T${hms}`;
}

function icsUtcNow(): string {
  return new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

function icsEscape(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

/** RFC 5545 75-octet UTF-8-safe line folding with CRLF. */
function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const out: string[] = [];
  let current = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (bytes + chBytes > limit && current.length > 0) {
      out.push(current);
      current = ` ${ch}`;
      bytes = 1 + chBytes;
      limit = 75;
    } else {
      current += ch;
      bytes += chBytes;
    }
  }
  if (current) out.push(current);
  return out.join("\r\n");
}

function shiftSummary(row: Assignment, includePersonName: boolean): string {
  const pos = positionLabel(row);
  const shift = row.shift_name_snapshot;
  const base = shift && shift !== pos ? `${pos} (${shift})` : pos;
  if (!includePersonName) return base;
  const person =
    row.staff_copy_label ?? row.employee_display_name_snapshot ?? "Open shift";
  return `${person}: ${base}`;
}

// Use the same opaque identity for a shift in full, personal and update files.
// Names, clock times and the order of other assignments can all change.
async function calendarUid(assignmentId: string) {
  const bytes = new TextEncoder().encode(
    `shifthappens/calendar/${assignmentId}`,
  );
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(hash, 0, 16), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `shift-${id}@shifthappens.local`;
}

export function buildScheduleIcs(options: {
  schedule: Pick<Schedule, "name">;
  assignments: readonly Assignment[];
  personName?: string | null;
  target: CalendarTarget;
  includeReminder?: boolean;
}) {
  const {
    schedule,
    assignments,
    personName,
    target,
    includeReminder = true,
  } = options;
  return buildRawScheduleIcs({
    scheduleName: schedule.name,
    personName: personName ?? null,
    target,
    includeReminder,
    events: assignments.map((row) => ({
      assignmentId: row.id,
      summary: shiftSummary(row, !personName),
      start: row.actual_start_datetime,
      end: row.actual_end_datetime,
      description: `${schedule.name} · ${row.shift_start_snapshot}-${row.shift_end_snapshot}`,
    })),
  });
}

export function buildRawShiftQrPayload(options: {
  summary: string;
  start: string;
  end: string;
  target: CalendarTarget;
}): string {
  const start = icsLocalStamp(options.start);
  const end = icsLocalStamp(options.end);
  const tz = options.target === "standard" ? `;TZID=${localTimezone()}` : "";
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    `SUMMARY:${icsEscape(options.summary)}`,
    `DTSTART${tz}:${start}`,
    `DTEND${tz}:${end}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

export async function buildRawScheduleIcs(options: {
  scheduleName: string;
  personName: string | null;
  includeReminder?: boolean;
  target: CalendarTarget;
  events: readonly {
    readonly assignmentId: string;
    readonly description?: string;
    readonly summary: string;
    readonly start: string;
    readonly end: string;
  }[];
}): Promise<string> {
  const tz = localTimezone();
  const name = options.personName
    ? `${options.personName} · ${options.scheduleName}`
    : options.scheduleName;
  const stamp = icsUtcNow();
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Shift Happens//Hospital Schedule//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscape(name)}`,
    `X-WR-TIMEZONE:${icsEscape(tz)}`,
  ];
  // Bound concurrent Web Crypto jobs even for large rosters.
  for (let i = 0; i < options.events.length; i += 128) {
    const batch = options.events.slice(i, i + 128);
    const ids = await Promise.all(
      batch.map((ev) => calendarUid(ev.assignmentId)),
    );
    for (const [index, ev] of batch.entries()) {
      const start = icsLocalStamp(ev.start);
      const end = icsLocalStamp(ev.end);
      lines.push("BEGIN:VEVENT", `UID:${ids[index]}`, `DTSTAMP:${stamp}`);
      if (options.target === "apple") {
        lines.push(`DTSTART:${start}`);
        lines.push(`DTEND:${end}`);
      } else {
        lines.push(`DTSTART;TZID=${tz}:${start}`);
        lines.push(`DTEND;TZID=${tz}:${end}`);
      }
      lines.push(`SUMMARY:${icsEscape(ev.summary)}`);
      lines.push(
        `DESCRIPTION:${icsEscape(ev.description ?? options.scheduleName)}`,
      );
      if (options.includeReminder) {
        lines.push(
          "BEGIN:VALARM",
          "TRIGGER:-PT60M",
          "ACTION:DISPLAY",
          `DESCRIPTION:${icsEscape(`${ev.summary} starts in 1 hour`)}`,
          "END:VALARM",
        );
      }
      lines.push("END:VEVENT");
    }
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

/**
 * Compact single-shift QR payload for iPhone Camera and Android scanners.
 * Uses local timestamps and short staff-safe fields so the QR scans reliably on paper.
 */
export function buildShiftQrPayload(
  row: Assignment,
  target: CalendarTarget,
): string {
  const pos = positionLabel(row);
  const summary =
    row.shift_name_snapshot && row.shift_name_snapshot !== pos
      ? `${pos} ${row.shift_name_snapshot}`
      : pos;
  return buildRawShiftQrPayload({
    summary,
    start: row.actual_start_datetime,
    end: row.actual_end_datetime,
    target,
  });
}

function safeFileSegment(value: string): string {
  return (
    [...value]
      .map((c) => (c < " " || '<>:"/\\|?*'.includes(c) ? " " : c))
      .join("")
      .replace(/\s+/g, " ")
      .trim() || "schedule"
  );
}

export function suggestedIcsFileName(
  scheduleName: string,
  personName?: string | null,
): string {
  const base = personName
    ? `${safeFileSegment(personName)} - ${safeFileSegment(scheduleName)}`
    : `${safeFileSegment(scheduleName)} - Staff Calendar`;
  return `${base.slice(0, 180)}.ics`;
}

export const chooseIcsDestination = (defaultName: string) =>
  save({
    title: "Save phone calendar file",
    defaultPath: defaultName,
    filters: [{ name: "Calendar file (.ics)", extensions: ["ics"] }],
  });

export const exportScheduleIcs = (
  destinationPath: string | null,
  content: string,
  overwriteToken: string | null = null,
) =>
  desktopInvoke<TextExportFile>("export_schedule_ics", {
    request: {
      destination_path: destinationPath,
      overwrite_token: overwriteToken,
      content,
    },
  });

/** Safe CSV formula neutralization per SECURITY.md. */
export function buildSafeCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number | null | undefined)[])[],
): string {
  const escapeCell = (raw: string | number | null | undefined) => {
    const str = raw == null ? "" : String(raw);
    const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    if (/[",\r\n]/.test(neutralized)) {
      return `"${neutralized.replace(/"/g, '""')}"`;
    }
    return neutralized;
  };
  return (
    [
      headers.map(escapeCell).join(","),
      ...rows.map((r) => r.map(escapeCell).join(",")),
    ].join("\r\n") + "\r\n"
  );
}

export const chooseCsvDestination = (defaultName: string) =>
  save({
    title: "Save CSV report",
    defaultPath: defaultName.endsWith(".csv")
      ? defaultName
      : `${defaultName}.csv`,
    filters: [{ name: "CSV spreadsheet", extensions: ["csv"] }],
  });

export const exportReportCsv = (
  destinationPath: string | null,
  content: string,
  overwriteToken: string | null = null,
) =>
  desktopInvoke<TextExportFile>("export_report_csv", {
    request: {
      destination_path: destinationPath,
      overwrite_token: overwriteToken,
      content,
    },
  });

/** Web preview fallback when running outside Tauri desktop shell. */
export function downloadTextFallback(
  filename: string,
  content: string,
  mime: string,
) {
  if (isTauri()) return false;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
