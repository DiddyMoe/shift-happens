import { useId, useMemo, useState, type SubmitEvent } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { ModalDialog } from "../components/ModalDialog";
import type { AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import {
  addLocalDays,
  displayLocalDate,
  formatLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { parseFlexibleTime } from "../lib/localTime";
import { colorStyle } from "../lib/magnetColor";
import { listPositions } from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import type { AddShiftRequest } from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
import { shiftNameHasClock } from "../lib/shiftTime";
import { listShiftTemplates, type ShiftTemplate } from "../lib/shiftTemplates";

type Request = Omit<AddShiftRequest, "acknowledged_warning_ids">;

/** Quick-add tokens read as a clock time: "7:00", "0700", "700", "7a", "7:30pm". */
const clockToken = /^(\d{1,2}:\d{2}|\d{3,4}|\d{1,2}(:\d{2})?(a|am|p|pm))$/;

const shiftLabel = (t: ShiftTemplate) => {
  const paid = formatHours(t.paid_minutes);
  return shiftNameHasClock(t.name, t.start_time, t.end_time)
    ? `${t.name} (${paid})`
    : `${t.name} · ${t.start_time}–${t.end_time} (${paid})`;
};

/** The shift this schedule already pairs with a position most often, or one
 * named after the position, such as "Project 0900–1730" for Project. */
function usualShift(
  positionId: string,
  positionName: string,
  roster: AssignmentIndex,
  shifts: readonly ShiftTemplate[],
) {
  const counts = new Map<string, number>();
  for (const row of roster.rows)
    if (row.shift_position_id === positionId)
      counts.set(
        row.shift_template_id,
        (counts.get(row.shift_template_id) ?? 0) + 1,
      );
  let best = "";
  for (const [id, count] of counts)
    if (shifts.some((t) => t.id === id) && count > (counts.get(best) ?? 0))
      best = id;
  if (best) return best;
  const name = positionName.toLowerCase() + " ";
  return shifts.find((t) => t.name.toLowerCase().startsWith(name))?.id ?? "";
}

/** A one-off shift on one day of a draft, outside its coverage. */
export function AddShift({
  schedule,
  roster,
  initialDate,
  initialEmployeeId = "",
  busy,
  onAdd,
  onClose,
}: {
  schedule: Schedule;
  roster: AssignmentIndex;
  initialDate: string;
  initialEmployeeId?: string;
  busy: boolean;
  onAdd: (request: Request) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const positions = useCommandQuery("active", () => listPositions("active"));
  const templates = useCommandQuery("active", () =>
    listShiftTemplates("active"),
  );
  // One ID per dialog: a confirmation after warnings resends the same shift.
  const [assignmentId] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(initialDate);
  const [positionId, setPositionId] = useState("");
  const [shiftId, setShiftId] = useState("");
  const [employeeId, setEmployeeId] = useState(initialEmployeeId);
  const [quickText, setQuickText] = useState("");
  const activePositions = useMemo(
    () => (positions.data ?? []).filter(isActive),
    [positions.data],
  );
  const shifts = useMemo(
    () => (templates.data ?? []).filter(isActive),
    [templates.data],
  );
  const staff = useMemo(
    () =>
      [...roster.employeesById.values()].sort((a, b) =>
        a.display_name.localeCompare(b.display_name),
      ),
    [roster],
  );
  const dayCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of roster.rows) {
      if (row.schedule_date === date && row.assigned_employee_id) {
        counts.set(
          row.assigned_employee_id,
          (counts.get(row.assigned_employee_id) ?? 0) + 1,
        );
      }
    }
    return counts;
  }, [roster.rows, date]);

  const selectedPos = activePositions.find((p) => p.id === positionId);
  const selectedShift = shifts.find((t) => t.id === shiftId);
  const selectedStaff = staff.find((e) => e.id === employeeId);
  const error = positions.error || templates.error;
  const inRange =
    Boolean(date) && date >= schedule.start_date && date <= schedule.end_date;
  const ready = inRange && Boolean(selectedPos) && Boolean(selectedShift);
  // Like the other record fields, the date error is read out on leaving the
  // field, not while the date is being typed.
  const [dateTouched, setDateTouched] = useState(false);
  const dateError =
    date !== "" && !inRange
      ? `Choose a date between ${displayLocalDate(schedule.start_date)} and ${displayLocalDate(schedule.end_date)}.`
      : "";
  useAnnouncement(dateTouched ? dateError : "");

  function add() {
    if (!ready || busy) return;
    onAdd({
      schedule_id: schedule.id,
      expected_schedule_revision: schedule.revision,
      assignment_id: assignmentId,
      schedule_date: date,
      shift_position_id: positionId,
      shift_template_id: shiftId,
      employee_id: employeeId || null,
    });
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    add();
  }

  const sameDayCount = selectedStaff
    ? (dayCounts.get(selectedStaff.id) ?? 0)
    : 0;

  // #32 Natural-Language Quick-Add Shift Parser (syncs straight into form fields)
  function applyQuickText(raw: string) {
    setQuickText(raw);
    const text = raw.trim().toLowerCase();
    if (!text) return;
    const tokens = text.split(/\s+/);

    // 1. Staff match ("open" clears employee; otherwise match display/first/last name)
    if (tokens.includes("open") || tokens.includes("unassigned")) {
      setEmployeeId("");
    } else {
      const matchedEmp = staff.find((e) => {
        const name = e.display_name.toLowerCase();
        const parts = name.split(/\s+/);
        return (
          text.includes(name) ||
          parts.some((p) => p.length >= 3 && tokens.includes(p))
        );
      });
      if (matchedEmp) setEmployeeId(matchedEmp.id);
    }

    // 2. Position match
    const matchedPos = activePositions.find((p) => {
      const n = p.name.toLowerCase();
      const lbl = (p.display_label ?? "").toLowerCase();
      return (
        text.includes(n) ||
        (lbl && text.includes(lbl)) ||
        n.split(/\s+/).some((w) => w.length >= 3 && tokens.includes(w))
      );
    });
    if (matchedPos) {
      setPositionId(matchedPos.id);
    }

    // 3. Shift template match: by name, then start time, then time of day.
    // Only clock-like tokens ("7:00", "0700", "7a") are times; a bare "17"
    // is a day of the month.
    const clocks = tokens
      .filter((t) => clockToken.test(t))
      .map(parseFlexibleTime)
      .filter((t) => t !== null);
    const matchedShift =
      shifts.find((s) => text.includes(s.name.toLowerCase())) ??
      shifts.find((s) => clocks.includes(s.start_time)) ??
      shifts.find(
        (s) =>
          (tokens.includes("night") && s.is_night_shift) ||
          (tokens.includes("day") && s.time_of_day === "day") ||
          ((tokens.includes("eve") || tokens.includes("evening")) &&
            s.time_of_day === "evening"),
      );
    if (matchedShift) {
      setShiftId(matchedShift.id);
    } else if (matchedPos) {
      const usual = usualShift(matchedPos.id, matchedPos.name, roster, shifts);
      if (usual) setShiftId(usual);
    }

    // 4. Date match (ISO date, weekday abbreviation, or day-of-month inside schedule range)
    const isoMatch = /\b\d{4}-\d{2}-\d{2}\b/.exec(text);
    if (isoMatch) {
      setDate(isoMatch[0]);
      return;
    }
    const wdMap: Record<string, number> = {
      sun: 0,
      sunday: 0,
      mon: 1,
      monday: 1,
      tue: 2,
      tues: 2,
      tuesday: 2,
      wed: 3,
      wednesday: 3,
      thu: 4,
      thur: 4,
      thurs: 4,
      thursday: 4,
      fri: 5,
      friday: 5,
      sat: 6,
      saturday: 6,
    };
    const wdTok = tokens.find((t) => Object.hasOwn(wdMap, t));
    const weekday = wdTok === undefined ? undefined : wdMap[wdTok];
    // A whole token, so the hour in "7:00" is not read as the 7th.
    const dayNumber = tokens.find((t) => /^([1-9]|[12]\d|3[01])$/.test(t));
    const startParsed = parseLocalDate(schedule.start_date);
    if (startParsed.ok && (weekday !== undefined || dayNumber)) {
      // "Thu 17" needs both to agree; the loop ends at the schedule's last day.
      for (let offset = 0; offset <= 400; offset++) {
        const cand = addLocalDays(startParsed.value, offset);
        if (!cand.ok) break;
        const iso = formatLocalDate(cand.value);
        if (iso > schedule.end_date) break;
        if (
          (!dayNumber || cand.value.day === Number(dayNumber)) &&
          (weekday === undefined || localWeekday(cand.value) === weekday)
        ) {
          setDate(iso);
          break;
        }
      }
    }
  }

  return (
    <ModalDialog
      className="dialog add-shift-dialog"
      aria-labelledby={titleId}
      busy={busy}
      onClose={onClose}
    >
      <div className="add-shift-head">
        <h2 id={titleId}>Add extra shift</h2>
        <span className="fine-print">
          {displayLocalDate(schedule.start_date)} –{" "}
          {displayLocalDate(schedule.end_date)}
        </span>
      </div>
      <p className="field-help">
        Adds a one-off shift on a single day of this draft (for example a
        Project day or second shift of a double) without changing coverage
        templates.
      </p>

      {/* #32 Single-Line Natural-Language Quick-Add Bar */}
      <div className="nlp-quick-box">
        <label htmlFor="nlp-quick-add">
          Quick add (type staff, position, day and shift, then press Enter)
        </label>
        <input
          id="nlp-quick-add"
          type="text"
          className="nlp-quick-input"
          placeholder="e.g. Maria Charge Thu 17 Day  or  Open Night Fri 18"
          value={quickText}
          disabled={busy}
          onChange={(e) => applyQuickText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
      </div>

      {/* Live magnet preview */}
      <div
        className="add-shift-preview"
        style={
          selectedShift
            ? colorStyle("--swatch", selectedShift.color_hex)
            : undefined
        }
      >
        <div className="add-shift-preview-main">
          <strong>
            {selectedStaff ? selectedStaff.display_name : "Open shift"}
            {selectedPos
              ? ` · ${selectedPos.display_label ?? selectedPos.name}`
              : ""}
          </strong>
          <span className="fine-print">
            {inRange ? displayLocalDate(date) : "Pick a date in range"}
            {selectedShift
              ? ` · ${shiftLabel(selectedShift)}`
              : " · Choose a position and shift"}
          </span>
        </div>
        {selectedStaff ? (
          <span className={sameDayCount > 0 ? "tag tag-warn" : "tag tag-ok"}>
            {sameDayCount > 0
              ? `Already working ${sameDayCount} shift${sameDayCount === 1 ? "" : "s"}`
              : "Free this day"}
          </span>
        ) : (
          <span className="tag">Unassigned</span>
        )}
      </div>

      {error ? (
        <LoadError
          message={error}
          onRetry={() => {
            positions.reload();
            templates.reload();
          }}
        />
      ) : (
        <form id="add-shift-form" onSubmit={submit}>
          <fieldset disabled={busy} className="emp-plain-fieldset">
            <div className="fields add-shift-fields">
              <label>
                Date
                <input
                  type="date"
                  required
                  min={schedule.start_date}
                  max={schedule.end_date}
                  aria-invalid={date !== "" && !inRange ? true : undefined}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  onBlur={() => setDateTouched(true)}
                />
                {dateError && <span className="field-error">{dateError}</span>}
              </label>
              <label>
                Position
                <select
                  required
                  value={positionId}
                  onChange={(e) => {
                    const position = activePositions.find(
                      (p) => p.id === e.target.value,
                    );
                    setPositionId(e.target.value);
                    if (position) {
                      const usual = usualShift(
                        position.id,
                        position.name,
                        roster,
                        shifts,
                      );
                      if (usual) setShiftId(usual);
                    }
                  }}
                >
                  <option value="" disabled>
                    {positions.data ? "Choose a position" : "Loading…"}
                  </option>
                  {activePositions.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Shift
                <select
                  required
                  value={shiftId}
                  onChange={(e) => setShiftId(e.target.value)}
                >
                  <option value="" disabled>
                    {templates.data ? "Choose a shift" : "Loading…"}
                  </option>
                  {shifts.map((t) => (
                    <option value={t.id} key={t.id}>
                      {shiftLabel(t)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Employee
                <select
                  value={employeeId}
                  onChange={(e) => setEmployeeId(e.target.value)}
                >
                  <option value="">Leave open</option>
                  {staff.map((e) => {
                    const working = dayCounts.get(e.id) ?? 0;
                    return (
                      <option value={e.id} key={e.id}>
                        {e.display_name}
                        {working > 0
                          ? ` (working ${working} shift${working === 1 ? "" : "s"} this day)`
                          : ""}
                      </option>
                    );
                  })}
                </select>
              </label>
            </div>
          </fieldset>
        </form>
      )}

      <div className="notice notice-warn add-shift-undo-note">
        <p>Adding an extra shift clears the current board undo history.</p>
      </div>

      <div className="dialog-actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="submit"
          form="add-shift-form"
          className="btn btn-primary"
          disabled={busy || !ready}
        >
          {busy ? "Adding…" : "Add shift"}
        </button>
      </div>
    </ModalDialog>
  );
}
