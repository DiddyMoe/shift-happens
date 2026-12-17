import { useMemo, useState } from "react";
import {
  assignmentsInRange,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import {
  displayLocalDate,
  displayLocalDateWithWeekday,
} from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import {
  computeStaffWindowMetrics,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";

/**
 * Available Bench / Free Staff Inspector Tab.
 * Lives cleanly inside the right docked inspector (or slide-over sheet on narrow
 * viewports) so opening it causes zero vertical shift of the schedule board.
 */
export function AvailableBenchDrawer({
  roster,
  policy,
  scheduleStart,
  scheduleEnd,
  dates,
  initialDate,
  readOnly,
  disabled,
  docked = true,
  onAssign,
  onInspectSlot,
  onClose,
}: {
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  scheduleStart: string;
  scheduleEnd: string;
  dates: readonly string[];
  initialDate: string;
  readOnly: boolean;
  disabled: boolean;
  docked?: boolean | undefined;
  onAssign: (slot: Assignment, employeeId: string) => void;
  onInspectSlot?: ((slot: Assignment, employeeId: string) => void) | undefined;
  onClose: () => void;
}) {
  const [date, setDate] = useState(
    dates.includes(initialDate) ? initialDate : (dates[0] ?? scheduleStart),
  );
  const [filter, setFilter] = useState<"all" | "prn_pt" | "night">("all");
  const [targetSlotId, setTargetSlotId] = useState("");

  const openOnDay = useMemo(
    () => roster.rows.filter((r) => r.schedule_date === date && r.open_shift),
    [roster.rows, date],
  );
  const selectedSlot =
    openOnDay.find((s) => s.id === targetSlotId) ?? openOnDay[0] ?? null;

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
      scheduleStart,
      scheduleEnd,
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
      const nightMismatch = Boolean(
        selectedSlot?.shift_night_snapshot && !emp.can_work_night_shift,
      );
      list.push({
        emp,
        scheduled,
        headroom,
        nightMismatch,
        rank:
          (nightMismatch ? 10 : 0) +
          (emp.employment_type === "prn"
            ? 0
            : emp.employment_type === "part_time"
              ? 1
              : 2),
      });
    }
    list.sort(
      (a, b) =>
        a.rank - b.rank ||
        b.headroom - a.headroom ||
        a.scheduled - b.scheduled ||
        a.emp.display_name.localeCompare(b.emp.display_name),
    );
    return list;
  }, [
    roster,
    dates,
    date,
    filter,
    scheduleStart,
    scheduleEnd,
    policy,
    selectedSlot,
  ]);

  return (
    <section className="bench-dock" aria-label="Free staff">
      <div className="bench-dock-head">
        <div className="cluster" style={{ justifyContent: "space-between" }}>
          <div className="cluster" style={{ gap: 6 }}>
            <strong>Free staff</strong>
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
                {displayLocalDateWithWeekday(d)}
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
            Target open shift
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
      </div>

      <div className="bench-dock-body">
        {bench.length === 0 ? (
          <p className="muted">
            No unscheduled staff match this filter on {displayLocalDate(date)}.
          </p>
        ) : (
          bench.map(({ emp, scheduled, headroom, nightMismatch }) => (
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
                  {nightMismatch && (
                    <span className="tag tag-danger">No nights</span>
                  )}
                </div>
                <div className="fine-print">
                  {formatHours(scheduled)} scheduled ·{" "}
                  {headroom > 0
                    ? `+${formatHours(headroom)} headroom`
                    : "Near cap"}
                  {emp.can_work_night_shift ? " · Night" : ""}
                </div>
              </div>
              {selectedSlot && !readOnly && (
                <div className="cluster" style={{ gap: 4, flexShrink: 0 }}>
                  {onInspectSlot ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={disabled}
                      title="Check PTO, eligibility, and rest rules before assigning"
                      onClick={() => onInspectSlot(selectedSlot, emp.id)}
                    >
                      Review
                    </button>
                  ) : null}
                  {!nightMismatch && (
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      disabled={disabled}
                      title="Assign directly (checks PTO and rule warnings)"
                      onClick={() => onAssign(selectedSlot, emp.id)}
                    >
                      Assign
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
