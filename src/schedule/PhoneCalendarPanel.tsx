import { useEffect, useMemo, useState } from "react";
import { CopyPath } from "../components/CopyPath";
import { PrintIcon } from "../components/icons";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { staffLabels } from "../lib/staffLabels";
import { useCalendarSave } from "./useCalendarSave";
import { boardShiftClock, isOpen, positionLabel } from "../lib/board";
import {
  buildScheduleIcs,
  buildShiftQrPayload,
  suggestedIcsFileName,
  type CalendarTarget,
} from "../lib/calendarExport";
import { dayTitle } from "../lib/handoffWeeks";
import { readCommandResult } from "../lib/ipc";
import { encodeQr } from "../lib/qrSvg";
import {
  listAssignments,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { plural } from "../lib/text";
import { LoadError } from "../RecordControls";
import { Failure, ScheduleChanged } from "./OutputNotices";

const calendarName = (row: Assignment) =>
  row.staff_copy_label ?? row.employee_display_name_snapshot ?? "Employee";

/** Crisp high-contrast SVG QR block with standard 4-module quiet zone. */
export function QrCodeGraphic({
  payload,
  label,
  size = 148,
}: {
  payload: string;
  label: string;
  size?: number;
}) {
  const qr = useMemo(() => {
    try {
      return encodeQr(payload);
    } catch {
      return null;
    }
  }, [payload]);

  if (!qr) return null;
  return (
    <svg
      className="phone-cal-qr-svg"
      width={size}
      height={size}
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={qr.size} height={qr.size} fill="#ffffff" />
      <path d={qr.path} fill="#0f172a" />
    </svg>
  );
}

/**
 * Send shifts to a staff member's phone calendar using a 272px left staff
 * master-detail desk: pick one person (or all staff for a manager master file),
 * save an .ics file, or click any shift to preview & print a portrait QR slip.
 */
export function PhoneCalendarPanel({
  schedule,
  onReload,
  onBusyChange,
}: {
  schedule: Schedule;
  onBusyChange: (busy: boolean) => void;
  onReload?: () => void;
}) {
  const [target, setTarget] = useState<CalendarTarget>("apple");
  const [personId, setPersonId] = useState<string>("all");
  const [staffSearch, setStaffSearch] = useState("");
  const [includeReminder, setIncludeReminder] = useState(true);
  const [shiftId, setShiftId] = useState<string>("");
  const {
    saveCalendar,
    saving,
    savedPath,
    saveError,
    saveNote,
    confirmation,
    clearResult,
  } = useCalendarSave();

  useEffect(() => {
    onBusyChange(saving);
    return () => onBusyChange(false);
  }, [saving, onBusyChange]);

  const query = useAsyncQuery(
    `phone-cal:${schedule.id}:${schedule.revision}`,
    async () => {
      const result = await listAssignments(
        schedule.id,
        undefined,
        schedule.revision,
      );
      if ("error" in result) return { failure: result.error, rows: null };
      const rows = readCommandResult(result);
      return {
        failure: null,
        rows: staffLabels([], rows).assignments(rows, true),
      };
    },
  );

  const failure = query.currentData?.failure ?? null;
  const changed = failure?.code === "stale_revision";

  const assigned = useMemo(
    () => (query.currentData?.rows ?? []).filter((row) => !isOpen(row)),
    [query.currentData?.rows],
  );

  const staff = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const row of assigned) {
      const id = row.assigned_employee_id;
      if (!id) continue;
      const existing = map.get(id);
      if (existing) existing.count += 1;
      else map.set(id, { id, name: calendarName(row), count: 1 });
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [assigned]);

  const filteredStaff = useMemo(() => {
    const needle = staffSearch.trim().toLowerCase();
    if (!needle) return staff;
    return staff.filter((s) => s.name.toLowerCase().includes(needle));
  }, [staff, staffSearch]);

  const selectedPerson =
    personId === "all" ? null : (staff.find((s) => s.id === personId) ?? null);

  const filteredShifts = useMemo(
    () =>
      personId === "all"
        ? assigned
        : assigned.filter((row) => row.assigned_employee_id === personId),
    [assigned, personId],
  );

  const shiftsByDate = useMemo(() => {
    const groups: { date: string; rows: Assignment[] }[] = [];
    for (const row of filteredShifts) {
      const last = groups.at(-1);
      if (last && last.date === row.schedule_date) last.rows.push(row);
      else groups.push({ date: row.schedule_date, rows: [row] });
    }
    return groups;
  }, [filteredShifts]);

  const activeShift: Assignment | undefined =
    filteredShifts.find((s) => s.id === shiftId) ?? filteredShifts[0];

  const qrPayload = useMemo(
    () => (activeShift ? buildShiftQrPayload(activeShift, target) : ""),
    [activeShift, target],
  );

  function selectPerson(id: string) {
    setPersonId(id);
    setShiftId("");
    clearResult();
  }

  function saveCalendarFile() {
    if (saving || !filteredShifts.length) return;
    const personName = selectedPerson?.name ?? null;
    return saveCalendar(suggestedIcsFileName(schedule.name, personName), () =>
      buildScheduleIcs({
        schedule,
        assignments: filteredShifts,
        personName,
        target,
        includeReminder,
      }),
    );
  }

  if (query.error) {
    return (
      <div className="phone-cal-panel phone-cal-empty">
        <LoadError message={query.error} onRetry={query.reload} />
      </div>
    );
  }
  if (changed) {
    return (
      <div className="phone-cal-panel phone-cal-empty">
        <ScheduleChanged onReload={onReload ?? query.reload} />
      </div>
    );
  }
  if (failure) {
    return (
      <div className="phone-cal-panel phone-cal-empty">
        <Failure error={failure} onRetry={query.reload} />
      </div>
    );
  }
  if (query.loading && !query.currentData) {
    return (
      <div className="phone-cal-panel phone-cal-empty">
        <p className="status-line">Loading scheduled shifts…</p>
      </div>
    );
  }

  return (
    <div className="print-studio-grid phone-cal-panel">
      <aside
        className="print-studio-rail phone-cal-rail export-controls"
        aria-label="Choose staff member"
      >
        <div className="print-studio-rail-body phone-cal-rail-body">
          <div className="print-studio-group">
            <span className="out-config-label">Whose shifts</span>
            {staff.length >= 6 && (
              <input
                type="search"
                className="wp-people-search"
                aria-label="Filter staff"
                placeholder="Filter staff…"
                value={staffSearch}
                onChange={(e) => setStaffSearch(e.target.value)}
              />
            )}
          </div>
          <div className="phone-cal-staff-list" role="group" aria-label="Staff">
            {!staffSearch.trim() && (
              <button
                type="button"
                className="phone-cal-staff-btn is-master"
                aria-pressed={personId === "all"}
                disabled={saving}
                onClick={() => selectPerson("all")}
              >
                <span className="phone-cal-staff-name">
                  All staff (master file)
                </span>
                <span className="phone-cal-staff-count display">
                  {assigned.length}
                </span>
              </button>
            )}
            {filteredStaff.map((s) => (
              <button
                key={s.id}
                type="button"
                className="phone-cal-staff-btn"
                aria-pressed={personId === s.id}
                disabled={saving}
                onClick={() => selectPerson(s.id)}
              >
                <span className="phone-cal-staff-name">{s.name}</span>
                <span className="phone-cal-staff-count display">{s.count}</span>
              </button>
            ))}
            {staffSearch.trim() && filteredStaff.length === 0 && (
              <p className="fine-print">No matching staff on this schedule.</p>
            )}
          </div>
        </div>
      </aside>

      <div className="print-studio-canvas phone-cal-canvas">
        <div className="phone-cal-detail">
          <div className="phone-cal-intro export-controls">
            <div>
              <h2>
                {selectedPerson
                  ? selectedPerson.name
                  : "All staff (master file)"}
              </h2>
              <p className="muted">
                {plural(filteredShifts.length, "shift")} ready. Only staff-safe
                shift times and positions are included.
              </p>
            </div>
            <div
              className="phone-cal-targets"
              role="group"
              aria-label="Choose calendar app"
            >
              <button
                type="button"
                className="phone-cal-target"
                aria-pressed={target === "apple"}
                disabled={saving}
                onClick={() => setTarget("apple")}
              >
                <strong>Apple Calendar</strong>
                <small>iPhone, iPad, Mac</small>
              </button>
              <button
                type="button"
                className="phone-cal-target"
                aria-pressed={target === "standard"}
                disabled={saving}
                onClick={() => setTarget("standard")}
              >
                <strong>Google &amp; Outlook</strong>
                <small>Android, web, Windows</small>
              </button>
            </div>
          </div>

          {assigned.length === 0 ? (
            <p className="notice notice-info export-controls">
              No assigned shifts in this schedule yet. Assign shifts first to
              share them to a phone calendar.
            </p>
          ) : (
            <>
              {!selectedPerson && (
                <p className="notice notice-info export-controls">
                  <strong>Master calendar file:</strong> includes every staff
                  member&rsquo;s shifts. Share with managers, or select one
                  person on the left for a personal phone calendar.
                </p>
              )}

              <section
                className="phone-cal-card phone-cal-ics-card export-controls"
                aria-label="Save calendar file"
              >
                <div className="phone-cal-card-head">
                  <h3>Calendar file (.ics)</h3>
                  <span className="tag display">
                    {plural(filteredShifts.length, "shift")}
                  </span>
                </div>
                <p className="fine-print">
                  {target === "apple"
                    ? "Tailored for Apple Calendar so shift hours stay pinned to local hospital time. Share by AirDrop, email, or text."
                    : "Formatted for Google Calendar and Outlook. Share the file by email or text so staff can import all shifts at once."}
                </p>
                <div className="phone-cal-ics-actions">
                  <label className="choice-line">
                    <input
                      type="checkbox"
                      disabled={saving}
                      checked={includeReminder}
                      onChange={(e) => setIncludeReminder(e.target.checked)}
                    />
                    <span>1-hour reminder before each shift</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={saving || filteredShifts.length === 0}
                    onClick={() => void saveCalendarFile()}
                  >
                    {saving
                      ? "Saving…"
                      : target === "apple"
                        ? "Save for Apple Calendar (.ics)…"
                        : "Save calendar file (.ics)…"}
                  </button>
                </div>
                {(savedPath || saveNote) && (
                  <div className="notice notice-success wp-saved">
                    <p>
                      <strong>{saveNote || "Calendar file saved."}</strong>{" "}
                      {savedPath && (
                        <span className="literal">{savedPath}</span>
                      )}
                    </p>
                    {savedPath && <CopyPath path={savedPath} />}
                  </div>
                )}
                {saveError && (
                  <p className="notice notice-error">{saveError}</p>
                )}
              </section>

              <section
                className="phone-cal-card phone-cal-qr-card"
                aria-label="Scan shift QR code"
              >
                <div className="phone-cal-card-head export-controls">
                  <div>
                    <h3>Camera QR slip (single shift)</h3>
                    <p className="fine-print">
                      Click any shift to update the QR slip, then scan with a
                      phone camera or print a portrait slip.
                    </p>
                  </div>
                  {activeShift && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => window.print()}
                    >
                      <PrintIcon />
                      Print QR slip
                    </button>
                  )}
                </div>

                <div className="phone-cal-qr-split">
                  <div
                    className="phone-cal-shift-list export-controls"
                    role="listbox"
                    aria-label="Shifts to share as QR"
                  >
                    {shiftsByDate.map((group) => (
                      <div key={group.date} className="phone-cal-shift-day">
                        <div className="phone-cal-shift-date">
                          {dayTitle(group.date)}
                        </div>
                        {group.rows.map((row) => {
                          const active = activeShift?.id === row.id;
                          return (
                            <button
                              key={row.id}
                              type="button"
                              role="option"
                              aria-selected={active}
                              className={`phone-cal-shift-item${active ? " is-active" : ""}`}
                              onClick={() => setShiftId(row.id)}
                            >
                              <span className="phone-cal-shift-main">
                                {!selectedPerson && (
                                  <strong>{calendarName(row)} · </strong>
                                )}
                                {positionLabel(row)}
                              </span>
                              <span className="phone-cal-shift-time display">
                                {boardShiftClock(row)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>

                  {activeShift && (
                    <div className="phone-cal-slip">
                      <div className="phone-cal-qr-box">
                        <QrCodeGraphic
                          payload={qrPayload}
                          size={168}
                          label={`Calendar QR code for ${calendarName(activeShift)}, ${dayTitle(activeShift.schedule_date)}, ${positionLabel(activeShift)} ${boardShiftClock(activeShift)}`}
                        />
                      </div>
                      <div className="phone-cal-slip-meta">
                        <span className="phone-cal-slip-schedule">
                          {schedule.name}
                        </span>
                        <strong>{calendarName(activeShift)}</strong>
                        <span>
                          {dayTitle(activeShift.schedule_date)} ·{" "}
                          {positionLabel(activeShift)}
                        </span>
                        <span className="display phone-cal-slip-clock">
                          {boardShiftClock(activeShift)}
                        </span>
                        <span className="phone-cal-slip-tip">
                          {target === "apple"
                            ? "Scan with iPhone or iPad Camera, then tap Add to Calendar."
                            : "Scan with your phone camera or calendar scanner to add this shift."}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      {confirmation}
    </div>
  );
}
