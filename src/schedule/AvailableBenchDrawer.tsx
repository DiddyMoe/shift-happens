import { useEffect, useMemo, useState } from "react";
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
  onDateHighlight,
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
  /** Highlights the active bench date column on the board while open. */
  onDateHighlight?: ((date: string | null) => void) | undefined;
  onClose: () => void;
}) {
  const [date, setDate] = useState(
    dates.includes(initialDate)
      ? initialDate
      : (dates[0] ?? schedule.start_date),
  );
  const [seenInitialDate, setSeenInitialDate] = useState(initialDate);
  const [filter, setFilter] = useState<"all" | "prn_pt" | "night">("all");
  const [targetSlotId, setTargetSlotId] = useState("");
  if (initialDate !== seenInitialDate) {
    setSeenInitialDate(initialDate);
    if (dates.includes(initialDate) && initialDate !== date) {
      setDate(initialDate);
      setTargetSlotId("");
    }
  }

  const openCountByDate = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of roster.rows) {
      if (r.open_shift && !r.locked) {
        counts.set(r.schedule_date, (counts.get(r.schedule_date) ?? 0) + 1);
      }
    }
    return counts;
  }, [roster.rows]);

  useEffect(() => {
    onDateHighlight?.(date);
    return () => onDateHighlight?.(null);
  }, [date, onDateHighlight]);

  const openOnDay = useMemo(
    () =>
      roster.rows.filter(
        (r) => r.schedule_date === date && r.open_shift && !r.locked,
      ),
    [roster.rows, date],
  );
  const lockedOpenOnDay = useMemo(
    () =>
      roster.rows.filter(
        (r) => r.schedule_date === date && r.open_shift && r.locked,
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

  const dateIdx = dates.indexOf(date);
  const canPrevDay = dateIdx > 0;
  const canNextDay = dateIdx >= 0 && dateIdx < dates.length - 1;
  const readyList = bench.filter(
    ({ choice }) => !choice || choice.tone === "ready",
  );
  const cautionList = bench.filter(({ choice }) => choice?.tone === "caution");
  const blockedList = bench.filter(({ choice }) => choice?.tone === "off");
  const availableCount = readyList.length + cautionList.length;

  const renderBenchCard = ({
    emp,
    scheduled,
    headroom,
    choice,
  }: (typeof bench)[number]) => {
    const canDragBench = !readOnly && choice?.tone !== "off";
    return (
      <div
        className={`bench-card${choice?.tone === "off" ? " is-away hatch-off" : ""}${canDragBench ? " is-draggable" : ""}`}
        key={emp.id}
        draggable={canDragBench}
        title={
          canDragBench
            ? "Drag onto an open shift on the board to assign"
            : undefined
        }
        onDragStart={
          canDragBench
            ? (event) => {
                event.dataTransfer.setData(
                  "application/x-shifthappens-bench-employee",
                  emp.id,
                );
                event.dataTransfer.effectAllowed = "copy";
              }
            : undefined
        }
      >
        <div className="bench-card-main">
          <div className="cluster" style={{ gap: 5 }}>
            {canDragBench && (
              <span
                className="bench-grip"
                aria-hidden="true"
                title="Drag onto an open shift on the board"
              >
                ⋮⋮
              </span>
            )}
            <strong>{emp.display_name}</strong>
            <span className="tag">
              {emp.employment_type === "prn"
                ? "PRN"
                : emp.employment_type === "part_time"
                  ? "PT"
                  : "FT"}
            </span>
            {choice?.tone === "caution" && (
              <span className="tag tag-warn">Caution</span>
            )}
            {choice?.tone === "off" && <span className="tag">Unavailable</span>}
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
        {selectedSlot && !readOnly && choice?.tone !== "off" && (
          <div className="cluster" style={{ gap: 4, flexShrink: 0 }}>
            {choice?.assignable && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                aria-disabled={disabled || !data || undefined}
                onClick={(event) => {
                  if (!disabled && data && event.detail <= 1)
                    onAssign(selectedSlot, emp.id);
                }}
              >
                Assign
                <span className="visually-hidden"> {emp.display_name}</span>
              </button>
            )}
            {onInspectSlot ? (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-disabled={disabled || undefined}
                title="Look at the shift with this person picked"
                onClick={(event) => {
                  if (!disabled && event.detail <= 1)
                    onInspectSlot(selectedSlot, emp.id);
                }}
              >
                Review
                <span className="visually-hidden"> {emp.display_name}</span>
              </button>
            ) : null}
          </div>
        )}
      </div>
    );
  };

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
            <span
              className={`tag ${availableCount > 0 ? "tag-ok" : "tag-warn"}`}
            >
              {ranked
                ? `${readyList.length} ready${cautionList.length > 0 ? ` · ${cautionList.length} caution` : ""}`
                : `${bench.length} unscheduled`}
            </span>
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

        <div className="bench-day-stepper">
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canPrevDay}
            aria-label="Previous day"
            title="Previous day"
            onClick={() => {
              if (canPrevDay) {
                setDate(dates[dateIdx - 1]!);
                setTargetSlotId("");
              }
            }}
          >
            ‹
          </button>
          <select
            aria-label="Choose day"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setTargetSlotId("");
            }}
          >
            {dates.map((d) => {
              const n = openCountByDate.get(d) ?? 0;
              return (
                <option key={d} value={d}>
                  {dayTitle(d)}
                  {n > 0 ? ` · ${n} open` : ""}
                </option>
              );
            })}
          </select>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canNextDay}
            aria-label="Next day"
            title="Next day"
            onClick={() => {
              if (canNextDay) {
                setDate(dates[dateIdx + 1]!);
                setTargetSlotId("");
              }
            }}
          >
            ›
          </button>
        </div>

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

        {openOnDay.length > 0 && !readOnly ? (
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
        ) : (
          lockedOpenOnDay.length > 0 &&
          !readOnly && (
            <p className="fine-print">
              {lockedOpenOnDay.length === 1
                ? "1 open shift on this day is locked. Unlock it on the board to assign."
                : `${lockedOpenOnDay.length} open shifts on this day are locked. Unlock one on the board to assign.`}
            </p>
          )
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
        ) : ranked ? (
          <>
            {readyList.length > 0 && (
              <>
                <p className="bench-group-label">
                  Ready now ({readyList.length})
                </p>
                {readyList.map(renderBenchCard)}
              </>
            )}
            {cautionList.length > 0 && (
              <>
                <p className="bench-group-label">
                  Caution / trade-off ({cautionList.length})
                </p>
                {cautionList.map(renderBenchCard)}
              </>
            )}
            {blockedList.length > 0 && (
              <details className="as-fold">
                <summary>Away, PTO, or blocked ({blockedList.length})</summary>
                <div className="bench-blocked-list">
                  {blockedList.map(renderBenchCard)}
                </div>
              </details>
            )}
          </>
        ) : (
          bench.map(renderBenchCard)
        )}
      </div>
    </section>
  );
}
