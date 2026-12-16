import { useMemo, useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { LoadError, Confirmation } from "../RecordControls";
import type { AssignmentIndex } from "../lib/board";
import { listPositions } from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import type { AddShiftRequest } from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
import { listShiftTemplates, type ShiftTemplate } from "../lib/shiftTemplates";

type Request = Omit<AddShiftRequest, "acknowledged_warning_ids">;

const shiftLabel = (t: ShiftTemplate) => {
  const clock = `${t.start_time}–${t.end_time}`;
  return t.name.includes(clock) ? t.name : `${t.name} · ${clock}`;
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
  const error = positions.error || templates.error;
  const inRange =
    date >= schedule.start_date && date <= schedule.end_date && !!date;
  const ready =
    inRange &&
    activePositions.some((p) => p.id === positionId) &&
    shifts.some((t) => t.id === shiftId);
  return (
    <Confirmation
      title="Add a shift"
      busy={busy}
      confirmDisabled={!ready}
      confirmLabel="Add shift"
      busyLabel="Adding…"
      onCancel={onClose}
      onConfirm={() =>
        onAdd({
          schedule_id: schedule.id,
          expected_schedule_revision: schedule.revision,
          assignment_id: assignmentId,
          schedule_date: date,
          shift_position_id: positionId,
          shift_template_id: shiftId,
          employee_id: employeeId || null,
        })
      }
    >
      <p>
        For one day of this draft only, such as a Project day or the second
        shift of a double. Undo history starts over.
      </p>
      {error ? (
        <LoadError
          message={error}
          onRetry={() => {
            positions.reload();
            templates.reload();
          }}
        />
      ) : (
        <fieldset disabled={busy} className="review-fields">
          <label>
            Date
            <input
              type="date"
              required
              min={schedule.start_date}
              max={schedule.end_date}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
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
              {staff.map((e) => (
                <option value={e.id} key={e.id}>
                  {e.display_name}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      )}
    </Confirmation>
  );
}
