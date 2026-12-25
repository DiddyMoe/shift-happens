import { useMemo, useState } from "react";
import { positionWithSlot, type AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import { employmentLabels } from "../lib/employees";
import {
  displayLocalDate,
  localDateOrdinal,
  parseLocalDate,
} from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import {
  scheduleHours,
  paidOnce,
  workweekRange,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { ReviewDialog } from "./ReviewDialog";

interface HoursBalanceProps {
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  scheduleStart: string;
  scheduleEnd: string;
  onSelectShift: (assignment: Assignment, candidateEmployeeId?: string) => void;
}

/**
 * The latest shift in a workweek with overtime, so moving it lowers the total.
 * An unlocked shift that adds paid time comes first.
 */
function latestOvertimeShift(
  shifts: readonly Assignment[],
  policy: SchedulingPolicy,
  weekOf: (a: Assignment) => string | undefined,
) {
  const paid = paidOnce(shifts);
  const minutes = new Map<string | undefined, number>();
  for (const a of shifts)
    minutes.set(weekOf(a), (minutes.get(weekOf(a)) ?? 0) + paid(a));
  const latestFirst = shifts
    .filter(
      (a) =>
        (minutes.get(weekOf(a)) ?? 0) > policy.weeklyOvertimeThresholdMinutes,
    )
    .reverse();
  return latestFirst.find((a) => !a.locked && paid(a) > 0) ?? latestFirst[0];
}

/** Pairs the people with overtime with people who still have hours to give. */
function useHoursBalance({
  roster,
  policy,
  scheduleStart,
  scheduleEnd,
}: Omit<HoursBalanceProps, "onSelectShift">) {
  return useMemo(() => {
    let totalOtMinutes = 0;
    let totalSlackMinutes = 0;
    const otDrivers: {
      employeeId: string;
      name: string;
      otMinutes: number;
    }[] = [];
    const slackStaff: {
      employeeId: string;
      name: string;
      employment: string;
      slackMinutes: number;
      scheduledMinutes: number;
      capMinutes: number;
    }[] = [];

    const startP = parseLocalDate(scheduleStart);
    const endP = parseLocalDate(scheduleEnd);
    const scheduleWeeks =
      startP.ok && endP.ok
        ? Math.max(
            1,
            (localDateOrdinal(endP.value) -
              localDateOrdinal(startP.value) +
              1) /
              7,
          )
        : 1;
    const defaultScheduleCap = Math.round(
      policy.weeklyOvertimeThresholdMinutes * scheduleWeeks,
    );

    for (const row of scheduleHours(
      roster,
      policy,
      scheduleStart,
      scheduleEnd,
    )) {
      if (row.overtimeMinutes > 0) {
        totalOtMinutes += row.overtimeMinutes;
        otDrivers.push({
          employeeId: row.employeeId,
          name: row.displayName,
          otMinutes: row.overtimeMinutes,
        });
      } else if (row.employmentType !== null) {
        // Former staff have no employment type and cannot take more shifts.
        const cap = row.targetPaidMinutes ?? defaultScheduleCap;
        // A target covers only complete periods; compare it with their hours.
        const scheduled = row.targetPeriodPaidMinutes ?? row.paidMinutes;
        const slack = Math.max(0, cap - scheduled);
        if (slack >= 240) {
          totalSlackMinutes += slack;
          slackStaff.push({
            employeeId: row.employeeId,
            name: row.displayName,
            employment: employmentLabels[row.employmentType],
            slackMinutes: slack,
            scheduledMinutes: scheduled,
            capMinutes: cap,
          });
        }
      }
    }
    otDrivers.sort((a, b) => b.otMinutes - a.otMinutes);
    slackStaff.sort((a, b) => b.slackMinutes - a.slackMinutes);
    // This runs after every edit, so look up shifts only for the staff shown
    // and work out each date's week once.
    const weeks = new Map<string, string | undefined>();
    const weekOf = ({ schedule_date: date }: Assignment) => {
      if (!weeks.has(date))
        weeks.set(date, workweekRange(date, policy.workweekStart)?.start);
      return weeks.get(date);
    };
    const allOtDrivers = otDrivers.flatMap((driver) => {
      const latestShift = latestOvertimeShift(
        roster.byPerson.get(driver.employeeId) ?? [],
        policy,
        weekOf,
      );
      return latestShift ? [{ ...driver, latestShift }] : [];
    });
    return {
      totalOtMinutes,
      totalSlackMinutes,
      otDriverCount: otDrivers.length,
      allOtDrivers,
      slackStaff,
    };
  }, [roster, policy, scheduleStart, scheduleEnd]);
}

function HoursBalance({
  analysis,
  titled = false,
  onSelectShift,
}: {
  analysis: ReturnType<typeof useHoursBalance>;
  /** The popover has no heading of its own. */
  titled?: boolean;
  onSelectShift: (assignment: Assignment, candidateEmployeeId?: string) => void;
}) {
  const [showAllOt, setShowAllOt] = useState(false);
  const [showAllSlack, setShowAllSlack] = useState(false);
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(
    () => analysis.allOtDrivers[0]?.employeeId ?? null,
  );
  const selectedDriver =
    analysis.allOtDrivers.find((d) => d.employeeId === selectedDriverId) ??
    analysis.allOtDrivers[0] ??
    null;
  const visibleOt = showAllOt
    ? analysis.allOtDrivers
    : analysis.allOtDrivers.slice(0, 6);
  const visibleSlack = showAllSlack
    ? analysis.slackStaff
    : analysis.slackStaff.slice(0, 6);
  return (
    <>
      <div className="cluster" style={{ justifyContent: "space-between" }}>
        {titled && <strong>Overtime and hours balance</strong>}
        <span className="tag tag-warn">
          {formatHours(analysis.totalOtMinutes)} OT ·{" "}
          {formatHours(analysis.totalSlackMinutes)} straight-time headroom
        </span>
      </div>
      <div className="ws-hours-cols">
        <section>
          <p className="fine-print" style={{ marginBottom: 6 }}>
            <strong>Overtime drivers ({analysis.otDriverCount})</strong>
          </p>
          <div className="ws-hours-list">
            {analysis.otDriverCount === 0 ? (
              <p className="muted">
                No staff are over the weekly overtime threshold.
              </p>
            ) : (
              visibleOt.map((d) => {
                const isSelected = selectedDriver?.employeeId === d.employeeId;
                return (
                  <div
                    className={`ws-hours-card${isSelected ? " is-selected" : ""}`}
                    key={d.employeeId}
                  >
                    <button
                      type="button"
                      className="ws-hours-pick"
                      aria-pressed={isSelected}
                      onClick={() => setSelectedDriverId(d.employeeId)}
                    >
                      <strong>{d.name}</strong>
                      <div className="fine-print">
                        +{formatHours(d.otMinutes)} OT ·{" "}
                        {positionWithSlot(d.latestShift)} (
                        {displayLocalDate(d.latestShift.schedule_date)})
                      </div>
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => onSelectShift(d.latestShift)}
                    >
                      Rebalance →
                    </button>
                  </div>
                );
              })
            )}
            {analysis.allOtDrivers.length > 6 && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => setShowAllOt((v) => !v)}
              >
                {showAllOt
                  ? "Show fewer"
                  : `Show all ${analysis.allOtDrivers.length}`}
              </button>
            )}
          </div>
        </section>
        <section>
          <p className="fine-print" style={{ marginBottom: 6 }}>
            <strong>
              Straight-time headroom ({analysis.slackStaff.length})
            </strong>
            {selectedDriver && (
              <> · click to test taking {selectedDriver.name}&rsquo;s shift</>
            )}
          </p>
          <div className="ws-hours-list">
            {analysis.slackStaff.length === 0 ? (
              <p className="muted">All active staff are near target hours.</p>
            ) : (
              visibleSlack.map((s) => (
                <div className="ws-hours-card" key={s.employeeId}>
                  <div>
                    <strong>{s.name}</strong>{" "}
                    <span className="fine-print">({s.employment})</span>
                    <div className="fine-print">
                      {formatHours(s.scheduledMinutes)} /{" "}
                      {formatHours(s.capMinutes)}
                    </div>
                  </div>
                  <div className="cluster" style={{ gap: 6, flexShrink: 0 }}>
                    <span className="tag tag-ok">
                      +{formatHours(s.slackMinutes)} slack
                    </span>
                    {selectedDriver && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        title={`Preview ${s.name} taking ${selectedDriver.name}'s ${positionWithSlot(selectedDriver.latestShift)} shift`}
                        onClick={() =>
                          onSelectShift(
                            selectedDriver.latestShift,
                            s.employeeId,
                          )
                        }
                      >
                        Try handoff →
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
            {analysis.slackStaff.length > 6 && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => setShowAllSlack((v) => !v)}
              >
                {showAllSlack
                  ? "Show fewer"
                  : `Show all ${analysis.slackStaff.length}`}
              </button>
            )}
          </div>
        </section>
      </div>
      <p className="fine-print">
        Tracked strictly in operational hours. Pick an overtime driver on the
        left and select Try handoff on any straight-time staff member to inspect
        rest, rules, and live board impact before saving.
      </p>
    </>
  );
}

export function HoursBalanceDialog({
  onClose,
  onSelectShift,
  ...props
}: HoursBalanceProps & { onClose: () => void }) {
  const analysis = useHoursBalance(props);
  return (
    <ReviewDialog title="Overtime and hours balance" onClose={onClose}>
      <HoursBalance
        analysis={analysis}
        onSelectShift={(shift, candidateEmployeeId) => {
          onClose();
          onSelectShift(shift, candidateEmployeeId);
        }}
      />
    </ReviewDialog>
  );
}
