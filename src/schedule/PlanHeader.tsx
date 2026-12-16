import type { Ref } from "react";
import { MenuChevron } from "../Popover";
import { displayLocalDate } from "../lib/localDate";
import type { HistoryState } from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
import type { ValidationResult } from "../lib/validation";
import { PlanPicker } from "./PlanPicker";
import { PlanTags } from "./PlanTags";
import type { BoardView } from "./useBoardPreferences";
import type { IssuesStatus } from "./useIssues";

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
          triggerClassName="btn ws-title-picker"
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
        {final && <span className="ws-readonly-hint">Read-only</span>}
        {archived && <span className="ws-readonly-hint">Archived</span>}
      </div>
    </div>
  );
}

export function HistoryActions({
  history,
  disabled,
  undo,
  redo,
}: {
  history: HistoryState;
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
    <>
      <button
        type="button"
        className="btn btn-sm btn-quiet"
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
        className="btn btn-sm btn-quiet"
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
      <span className="ws-cmd-sep" aria-hidden="true" />
    </>
  );
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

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
  onJumpTier?: ((kind: "error" | "open" | "warning") => void) | undefined;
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
          onClick={() => (onJumpTier ? onJumpTier("error") : onClick())}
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
          onClick={() => (onJumpTier ? onJumpTier("open") : onClick())}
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
          onClick={() => (onJumpTier ? onJumpTier("warning") : onClick())}
        >
          <span aria-hidden="true">▲</span>
          <span>{warnings}</span>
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
