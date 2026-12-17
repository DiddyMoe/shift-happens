import { useMemo, type Ref } from "react";
import { MenuChevron, Popover } from "../Popover";
import { formatHours } from "../lib/duration";
import { employmentLabels } from "../lib/employees";
import {
  displayLocalDate,
  localDateOrdinal,
  parseLocalDate,
} from "../lib/localDate";
import type { HistoryState } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import {
  computeFairnessSummary,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import type { ValidationResult } from "../lib/validation";
import { positionWithSlot, type AssignmentIndex } from "../lib/board";
import { PlanPicker } from "./PlanPicker";
import { PlanTags } from "./PlanTags";
import type { BoardView } from "./useBoardPreferences";
import type { IssuesStatus } from "./useIssues";
import { plural } from "../lib/text";

const VIEW_CHOICES: readonly (readonly [BoardView, string, string])[] = [
  ["employees", "Staff", "View schedule by staff member"],
  ["positions", "Position", "View schedule by department position"],
  ["handoff", "Handoff", "View 24-hour day handoff timeline and scrubber"],
  ["fairness", "Fairness", "View workload, weekend, night, and rest fairness"],
];

export function WorkspaceViewSwitcher({
  view,
  onChange,
}: {
  view: BoardView;
  onChange: (next: BoardView) => void;
}) {
  return (
    <div
      className="segmented ws-view-switcher"
      role="group"
      aria-label="Board view"
    >
      {VIEW_CHOICES.map(([value, text, title]) => (
        <button
          key={value}
          type="button"
          title={title}
          aria-pressed={view === value}
          onClick={() => onChange(value)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function PlanTitle({
  ref,
  plan,
  schedules,
  details,
  currentId,
  kind,
  final,
  archived,
  onSwitch,
  onGenerate,
}: {
  ref: Ref<HTMLHeadingElement>;
  plan: Schedule;
  schedules: readonly Schedule[];
  details: ReadonlyMap<string, string>;
  currentId: string | null;
  kind: "current" | "most_recent" | null;
  final: boolean;
  archived: boolean;
  onSwitch: () => void;
  onGenerate: () => void;
}) {
  const planDetail = details.get(plan.id);
  return (
    <div className="ws-cmd-left">
      <div className="ws-title-row">
        <h1 id="page-title" ref={ref} tabIndex={-1} className="visually-hidden">
          {plan.name}
          {planDetail && " · " + planDetail}
        </h1>
        <PlanPicker
          schedules={schedules}
          details={details}
          openId={plan.id}
          currentId={currentId}
          onSwitch={onSwitch}
          onGenerate={onGenerate}
          triggerClassName="btn btn-sm ws-title-picker"
          triggerLabel={
            <>
              {kind === "current" && (
                <span
                  className="ws-status-dot is-current"
                  title="Current schedule"
                  aria-hidden="true"
                />
              )}
              <span className="ws-title-picker-text">{plan.name}</span>
              <MenuChevron />
            </>
          }
        />
        <span className="ws-kind">
          {kind === "most_recent" && <span className="tag">Most recent</span>}
          <PlanTags schedule={plan} current={false} />
        </span>
        <span className="ws-date-inline display">
          {displayLocalDate(plan.start_date)} –{" "}
          {displayLocalDate(plan.end_date)}
        </span>
        {planDetail && <span className="fine-print">{planDetail}</span>}
        {(final || archived) && (
          <span className="ws-readonly-hint">Read-only</span>
        )}
      </div>
    </div>
  );
}

export function HistoryActions({
  history,
  recentLog = [],
  disabled,
  undo,
  redo,
}: {
  history: HistoryState;
  recentLog?: readonly { action: string; time: string }[];
  disabled: boolean;
  undo: () => void;
  redo: () => void;
}) {
  const undoTitle = history.undo?.summary
    ? `Undo: ${history.undo.summary} (Ctrl+Z)`
    : "Undo (Ctrl+Z)";
  const redoTitle = history.redo?.summary
    ? `Redo: ${history.redo.summary} (Ctrl+Y)`
    : "Redo (Ctrl+Y)";
  return (
    <div className="ws-history-group" role="group" aria-label="Edit history">
      <button
        type="button"
        className="btn btn-sm btn-quiet ws-history-btn"
        disabled={disabled || !history.undo}
        aria-label={undoTitle}
        aria-keyshortcuts="Control+Z"
        title={undoTitle}
        onClick={undo}
      >
        <span aria-hidden="true">↶</span>
        {history.undo_count > 0 && (
          <span className="ws-count">{history.undo_count}</span>
        )}
      </button>
      <button
        type="button"
        className="btn btn-sm btn-quiet ws-history-btn"
        disabled={disabled || !history.redo}
        aria-label={redoTitle}
        aria-keyshortcuts="Control+Y Control+Shift+Z"
        title={redoTitle}
        onClick={redo}
      >
        <span aria-hidden="true">↷</span>
        {history.redo_count > 0 && (
          <span className="ws-count">{history.redo_count}</span>
        )}
      </button>
      <Popover
        label={<MenuChevron />}
        className="btn btn-sm btn-quiet ws-history-btn"
        ariaLabel="Recent edit history"
        title="View recent schedule edits & undo stack"
        panelLabel="Recent edits"
        panelClassName="ws-history-popover"
        disabled={disabled}
      >
        <div className="cluster" style={{ justifyContent: "space-between" }}>
          <strong>Undo and redo</strong>
          <span className="fine-print">
            {history.undo_count} undo · {history.redo_count} redo
          </span>
        </div>
        <ul className="ws-history-list">
          {history.undo?.summary && (
            <li className="ws-history-item is-next">
              <span>Next undo: {history.undo.summary}</span>
              <kbd>Ctrl+Z</kbd>
            </li>
          )}
          {history.redo?.summary && (
            <li className="ws-history-item">
              <span>Next redo: {history.redo.summary}</span>
              <kbd>Ctrl+Y</kbd>
            </li>
          )}
          {recentLog.map((entry, idx) => (
            <li className="ws-history-item" key={`${entry.time}:${idx}`}>
              <span>{entry.action}</span>
              <span className="fine-print">{entry.time}</span>
            </li>
          ))}
          {!history.undo?.summary &&
            !history.redo?.summary &&
            recentLog.length === 0 && (
              <li className="ws-history-item">
                <span className="muted">
                  No edits recorded in this session yet.
                </span>
              </li>
            )}
        </ul>
      </Popover>
    </div>
  );
}

/**
 * #36 (Revised — Hours-Only, Zero Currency): Straight-Time vs. Overtime Hours Rebalancer.
 * Pairs shifts pushing employees into weekly overtime directly with qualified
 * under-scheduled straight-time staff who still have weekly headroom.
 */
export function HoursBalanceButton({
  roster,
  policy,
  scheduleStart,
  scheduleEnd,
  disabled,
  onSelectShift,
}: {
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  scheduleStart: string;
  scheduleEnd: string;
  disabled: boolean;
  onSelectShift: (assignment: Assignment) => void;
}) {
  const analysis = useMemo(() => {
    const summary = computeFairnessSummary(
      roster,
      policy,
      scheduleStart,
      scheduleEnd,
    );
    let totalOtMinutes = 0;
    let totalSlackMinutes = 0;
    const otDrivers: {
      employeeId: string;
      name: string;
      otMinutes: number;
      latestShift: Assignment;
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

    for (const row of summary.rows) {
      if (row.overtimeMinutes > 0) {
        totalOtMinutes += row.overtimeMinutes;
        const shifts = roster.byPerson.get(row.employeeId) ?? [];
        const latestShift = shifts[shifts.length - 1];
        if (latestShift) {
          otDrivers.push({
            employeeId: row.employeeId,
            name: row.displayName,
            otMinutes: row.overtimeMinutes,
            latestShift,
          });
        }
      } else {
        const cap = row.targetPaidMinutes ?? defaultScheduleCap;
        const slack = Math.max(0, cap - row.paidMinutes);
        if (slack >= 240) {
          totalSlackMinutes += slack;
          slackStaff.push({
            employeeId: row.employeeId,
            name: row.displayName,
            employment: row.employmentType
              ? employmentLabels[row.employmentType]
              : "Staff",
            slackMinutes: slack,
            scheduledMinutes: row.paidMinutes,
            capMinutes: cap,
          });
        }
      }
    }
    otDrivers.sort((a, b) => b.otMinutes - a.otMinutes);
    slackStaff.sort((a, b) => b.slackMinutes - a.slackMinutes);
    return { totalOtMinutes, totalSlackMinutes, otDrivers, slackStaff };
  }, [roster, policy, scheduleStart, scheduleEnd]);

  // Calm Technology: stay out of the primary command header when OT is 0h.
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
      <div className="cluster" style={{ justifyContent: "space-between" }}>
        <strong>Overtime and hours balance</strong>
        <span className="tag tag-warn">
          {formatHours(analysis.totalOtMinutes)} OT ·{" "}
          {formatHours(analysis.totalSlackMinutes)} straight-time headroom
        </span>
      </div>
      <div className="ws-hours-cols">
        <section>
          <p className="fine-print" style={{ marginBottom: 6 }}>
            <strong>Overtime drivers ({analysis.otDrivers.length})</strong>
          </p>
          <div className="ws-hours-list">
            {analysis.otDrivers.length === 0 ? (
              <p className="muted">
                No staff are over the weekly overtime threshold.
              </p>
            ) : (
              analysis.otDrivers.slice(0, 6).map((d) => (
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
        reassign that person's latest shift in the inspector.
      </p>
    </Popover>
  );
}

/**
 * Unified Schedule Health Pill (Endsley 3-Tier SA).
 * Replaces Review issues + 4 redundant toolbar issue pills with one compact
 * triage pill: click a tier segment to jump straight to that issue kind, or
 * click the summary to open the full Issues panel.
 */
export function ReviewIssuesButton({
  ref,
  result,
  status,
  openCount,
  disabled,
  isDocked,
  issuesOpen,
  onClick,
  onJumpTier,
}: {
  ref: Ref<HTMLButtonElement>;
  result: ValidationResult | null;
  status: IssuesStatus;
  openCount: number;
  disabled: boolean;
  isDocked: boolean;
  issuesOpen: boolean;
  onClick: () => void;
  onJumpTier: (kind: "error" | "open" | "warning") => void;
}) {
  const errors = result?.error_count ?? 0;
  const warnings = Math.max(0, (result?.warning_count ?? 0) - openCount);
  const issueCount = errors + (result?.warning_count ?? 0);
  const incomplete = Boolean(result && (!result.complete || result.truncated));

  const issuesLabel =
    status === "checking"
      ? "Schedule health · Checking rules"
      : status === "failed"
        ? "Schedule health · Check failed"
        : status === "idle"
          ? "Schedule health · Check rules"
          : incomplete
            ? `Schedule health · Incomplete check · ${plural(issueCount, "finding", "findings")} · ${plural(openCount, "open shift", "open shifts")}`
            : `Schedule health · ${plural(errors, "blocker", "blockers")} · ${plural(openCount, "open shift", "open shifts")} · ${plural(warnings, "warning", "warnings")}`;

  if (
    status !== "done" ||
    !result ||
    (errors === 0 && openCount === 0 && warnings === 0 && !incomplete)
  ) {
    return (
      <button
        ref={ref}
        type="button"
        className="btn btn-sm"
        disabled={disabled}
        aria-pressed={isDocked ? issuesOpen : undefined}
        aria-haspopup={isDocked ? undefined : "dialog"}
        aria-label={issuesLabel}
        title={issuesLabel}
        onClick={onClick}
      >
        {status === "checking"
          ? "Checking…"
          : status === "failed"
            ? "Check failed"
            : status === "idle"
              ? "Check issues"
              : "✓ Ready"}
      </button>
    );
  }

  return (
    <div
      className="ws-health-pill"
      data-open={issuesOpen ? "true" : undefined}
      role="group"
      aria-label={issuesLabel}
    >
      {errors > 0 && (
        <button
          type="button"
          className="ws-health-seg is-error"
          disabled={disabled}
          title={`Jump to next blocking error (${errors} total)`}
          onClick={() => onJumpTier("error")}
        >
          <span aria-hidden="true">●</span>
          <span>
            {errors} {errors === 1 ? "blocker" : "blockers"}
          </span>
        </button>
      )}
      {openCount > 0 && (
        <button
          type="button"
          className="ws-health-seg is-open"
          disabled={disabled}
          title={`Jump to next open shift (${openCount} total)`}
          onClick={() => onJumpTier("open")}
        >
          <span aria-hidden="true">○</span>
          <span>{openCount} open</span>
        </button>
      )}
      {warnings > 0 && (
        <button
          type="button"
          className="ws-health-seg is-warn"
          disabled={disabled}
          title={`Jump to next advisory warning (${warnings} total)`}
          onClick={() => onJumpTier("warning")}
        >
          <span>
            {warnings} {warnings === 1 ? "warning" : "warnings"}
          </span>
        </button>
      )}
      <button
        ref={ref}
        type="button"
        className="ws-health-seg"
        disabled={disabled}
        aria-pressed={isDocked ? issuesOpen : undefined}
        aria-haspopup={isDocked ? undefined : "dialog"}
        title="Open Issues panel"
        onClick={onClick}
      >
        Issues{incomplete ? "+" : ""}
      </button>
    </div>
  );
}
