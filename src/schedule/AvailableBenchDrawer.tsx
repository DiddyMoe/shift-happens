import { useMemo, useState } from "react";
import { RecordFeedback } from "../RecordControls";
import {
  assignmentsInRange,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import { hoursChange, rankCandidates } from "../lib/candidateRanking";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import type { Feedback } from "../lib/recordFeedback";
import type { Assignment, Schedule } from "../lib/schedules";
import {
  computeStaffWindowMetrics,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { useAssignmentCandidates } from "./useAssignmentCandidates";

/**
 * "Free staff": everyone without a shift on a day. With an open shift picked
 * they come in the same order, with the same reasons, as in its own panel.
 */
export function AvailableBenchDrawer({
  roster,
  policy,
  schedule,
  refresh,
  dates,
  initialDate,
  readOnly,
  disabled,
  docked = true,
  feedback,
  busy,
  onReload,
  onAssign,
  onInspectSlot,
  onClose,
}: {
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  schedule: Schedule;
  /** Null while the workspace rereads what decides who can work. */
  refresh: number | null;
  dates: readonly string[];
  initialDate: string;
  readOnly: boolean;
  disabled: boolean;
  docked?: boolean | undefined;
  /** Set when this is a modal drawer, which covers the workspace's message. */
  feedback: Feedback | null;
  busy: boolean;
  onReload: () => void;
  onAssign: (slot: Assignment, employeeId: string) => void;
  onInspectSlot?: ((slot: Assignment, employeeId: string) => void) | undefined;
  onClose: () => void;
}) {
  const [date, setDate] = useState(
    dates.includes(initialDate)
      ? initialDate
      : (dates[0] ?? schedule.start_date),
  );
  const [filter, setFilter] = useState<"all" | "prn_pt" | "night">("all");
  const [targetSlotId, setTargetSlotId] = useState("");

  const openOnDay = useMemo(
    () =>
      roster.rows.filter(
        (r) => r.schedule_date === date && r.open_shift && !r.locked,
      ),
    [roster.rows, date],
  );
  const selectedSlot =
    openOnDay.find((s) => s.id === targetSlotId) ?? openOnDay[0] ?? null;

  const {
    data,
    previous,
    error: readError,
  } = useAssignmentCandidates(
    schedule,
    readOnly ? null : selectedSlot,
    refresh,
  );
  const read = data ?? previous;
  const ranked = useMemo(
    () =>
      read && selectedSlot
        ? new Map(
            rankCandidates(read.candidates, selectedSlot, roster, policy).map(
              (choice, place) => [choice.employeeId, { ...choice, place }],
            ),
          )
        : null,
    [read, selectedSlot, roster, policy],
  );

  const bench = useMemo(() => {
    const busyIds = new Set<string>();
    for (const row of roster.rows) {
      if (row.schedule_date === date && row.assigned_employee_id) {
        busyIds.add(row.assigned_employee_id);
      }
    }
    const metrics = computeStaffWindowMetrics(
      (first, last) => assignmentsInRange(roster.rows, first, last),
      dates,
      roster.employeesById,
      policy,
      schedule.start_date,
      schedule.end_date,
    );
    const windowWeeks = Math.max(1, dates.length / 7);
    const fallbackCap = Math.round(
      policy.weeklyOvertimeThresholdMinutes * windowWeeks,
    );
    const list = [];
    for (const emp of roster.employeesById.values()) {
      if (busyIds.has(emp.id)) continue;
      if (filter === "prn_pt" && emp.employment_type === "full_time") continue;
      if (filter === "night" && !emp.can_work_night_shift) continue;
      const m = metrics.get(emp.id);
      const scheduled = m?.visiblePaidMinutes ?? 0;
      const cap = m?.targetMinutes ?? fallbackCap;
      const headroom = Math.max(0, cap - scheduled);
      list.push({ emp, scheduled, headroom, choice: ranked?.get(emp.id) });
    }
    list.sort(
      (a, b) =>
        (a.choice?.place ?? Infinity) - (b.choice?.place ?? Infinity) ||
        b.headroom - a.headroom ||
        a.scheduled - b.scheduled ||
        a.emp.display_name.localeCompare(b.emp.display_name),
    );
    return list;
  }, [roster, dates, date, filter, schedule, policy, ranked]);

  return (
    <section className="bench-dock" aria-label="Free staff">
      {feedback && (
        <div className="sheet-feedback-pin">
          <RecordFeedback
            feedback={feedback}
            busy={busy}
            onReload={onReload}
            reloadLabel="Reload schedule"
          />
        </div>
      )}
      <div className="bench-dock-head">
        <div className="cluster" style={{ justifyContent: "space-between" }}>
          <div className="cluster" style={{ gap: 6 }}>
            <h2
              id="bench-title"
              tabIndex={-1}
              style={{ font: "inherit", fontWeight: 650 }}
            >
              Free staff
            </h2>
            <span className="tag tag-ok">{bench.length} unscheduled</span>
          </div>
          {!docked && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={onClose}
            >
              Close
            </button>
          )}
        </div>

        <label>
          Day
          <select
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setTargetSlotId("");
            }}
          >
            {dates.map((d) => (
              <option key={d} value={d}>
                {dayTitle(d)}
              </option>
            ))}
          </select>
        </label>

        <div className="segmented" role="group" aria-label="Free staff filter">
          {(
            [
              ["all", "All free"],
              ["prn_pt", "PRN / PT"],
              ["night", "Night-eligible"],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              aria-pressed={filter === k}
              onClick={() => setFilter(k)}
            >
              {lbl}
            </button>
          ))}
        </div>

        {openOnDay.length > 0 && !readOnly && (
          <label>
            Open shift
            <select
              value={selectedSlot?.id ?? ""}
              onChange={(e) => setTargetSlotId(e.target.value)}
            >
              {openOnDay.map((slot) => (
                <option key={slot.id} value={slot.id}>
                  {positionWithSlot(slot)} · {slot.shift_name_snapshot}
                </option>
              ))}
            </select>
          </label>
        )}
        {readError && (
          <p role="alert" className="fine-print">
            Who can take this shift could not be checked. {readError}
          </p>
        )}
      </div>

      <div className="bench-dock-body">
        {bench.length === 0 ? (
          <p className="muted">
            No unscheduled staff match this filter on {dayTitle(date)}.
          </p>
        ) : (
          bench.map(({ emp, scheduled, headroom, choice }) => (
            <div className="bench-card" key={emp.id}>
              <div className="bench-card-main">
                <div className="cluster" style={{ gap: 5 }}>
                  <strong>{emp.display_name}</strong>
                  <span className="tag">
                    {emp.employment_type === "prn"
                      ? "PRN"
                      : emp.employment_type === "part_time"
                        ? "PT"
                        : "FT"}
                  </span>
                </div>
                <div className="fine-print">
                  {choice
                    ? `${choice.assignable ? `${hoursChange(choice)}, ` : ""}${choice.summary}`
                    : `${formatHours(scheduled)} in this schedule, ${
                        headroom > 0
                          ? `room for ${formatHours(headroom)} more`
                          : "no room for more"
                      }`}
                </div>
              </div>
              {selectedSlot && !readOnly && (
                <div className="cluster" style={{ gap: 4, flexShrink: 0 }}>
                  {onInspectSlot ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      aria-disabled={disabled || undefined}
                      title="Look at the shift with this person picked"
                      onClick={(event) => {
                        // Review moves under the pointer when Assign hides.
                        if (!disabled && event.detail <= 1)
                          onInspectSlot(selectedSlot, emp.id);
                      }}
                    >
                      Review
                      <span className="visually-hidden">
                        {" "}
                        {emp.display_name}
                      </span>
                    </button>
                  ) : null}
                  {choice?.assignable && (
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      aria-disabled={disabled || !data || undefined}
                      onClick={(event) => {
                        // The second click of a double click would fill the
                        // next open shift.
                        if (!disabled && data && event.detail <= 1)
                          onAssign(selectedSlot, emp.id);
                      }}
                    >
                      Assign
                      <span className="visually-hidden">
                        {" "}
                        {emp.display_name}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
