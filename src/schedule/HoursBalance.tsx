import { useMemo } from "react";
import { MenuChevron, Popover } from "../Popover";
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
  onSelectShift: (assignment: Assignment) => void;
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
    const shownOtDrivers = otDrivers.slice(0, 6).flatMap((driver) => {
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
      shownOtDrivers,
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
  onSelectShift: (assignment: Assignment) => void;
}) {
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
              analysis.shownOtDrivers.map((d) => (
                <div className="ws-hours-card" key={d.employeeId}>
                  <div>
                    <strong>{d.name}</strong>
                    <div className="fine-print">
                      +{formatHours(d.otMinutes)} OT ·{" "}
                      {positionWithSlot(d.latestShift)} (
                      {displayLocalDate(d.latestShift.schedule_date)})
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => onSelectShift(d.latestShift)}
                  >
                    Rebalance →
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
        <section>
          <p className="fine-print" style={{ marginBottom: 6 }}>
            <strong>
              Straight-time headroom ({analysis.slackStaff.length})
            </strong>
          </p>
          <div className="ws-hours-list">
            {analysis.slackStaff.length === 0 ? (
              <p className="muted">All active staff are near target hours.</p>
            ) : (
              analysis.slackStaff.slice(0, 6).map((s) => (
                <div className="ws-hours-card" key={s.employeeId}>
                  <div>
                    <strong>{s.name}</strong>{" "}
                    <span className="fine-print">({s.employment})</span>
                    <div className="fine-print">
                      {formatHours(s.scheduledMinutes)} /{" "}
                      {formatHours(s.capMinutes)}
                    </div>
                  </div>
                  <span className="tag tag-ok">
                    +{formatHours(s.slackMinutes)} slack
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
      <p className="fine-print">
        Tracked strictly in operational hours. Select Rebalance to swap or
        reassign that person's latest shift in an overtime week. The shift opens
        in a panel beside the board.
      </p>
    </>
  );
}

/** The classic header's overtime button. It is hidden without overtime. */
export function HoursBalanceButton({
  disabled,
  ...props
}: HoursBalanceProps & { disabled: boolean }) {
  const analysis = useHoursBalance(props);
  if (analysis.totalOtMinutes <= 0) return null;
  return (
    <Popover
      label={
        <>
          <span>{formatHours(analysis.totalOtMinutes)} OT</span>
          <MenuChevron />
        </>
      }
      className="ws-hours-balance-btn has-ot"
      ariaLabel="Overtime and straight-time hours balance"
      title="View overtime hours paired with available straight-time staff headroom"
      panelLabel="Overtime and straight-time hours balance"
      panelClassName="ws-hours-popover"
      disabled={disabled}
    >
      <HoursBalance
        titled
        analysis={analysis}
        onSelectShift={props.onSelectShift}
      />
    </Popover>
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
        onSelectShift={(shift) => {
          onClose();
          onSelectShift(shift);
        }}
      />
    </ReviewDialog>
  );
}
