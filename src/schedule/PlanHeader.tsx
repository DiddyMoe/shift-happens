import { useCallback, useRef, type Ref, type RefObject } from "react";
import { MenuChevron, Popover } from "../Popover";
import { displayLocalDate } from "../lib/localDate";
import type { HistoryState } from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
import type { FindingCounts, ValidationResult } from "../lib/validation";
import { historySummary } from "./editSentence";
import { PlanPicker } from "./PlanPicker";
import { PlanTags } from "./PlanTags";
import type { BoardView } from "./useBoardPreferences";
import type { IssuesStatus } from "./useIssues";
import { plural } from "../lib/text";

const VIEW_CHOICES: readonly (readonly [BoardView, string, string])[] = [
  ["employees", "Staff", "View schedule by staff member"],
  ["positions", "Positions", "View schedule by department position"],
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

/** What Undo and Redo would do next, and the latest edits in this session. */
export function HistoryList({
  history,
  recentLog,
}: {
  history: HistoryState;
  recentLog: readonly { action: string; time: string }[];
}) {
  return (
    <>
      <div className="cluster" style={{ justifyContent: "space-between" }}>
        <strong>Undo and redo</strong>
        <span className="fine-print">
          {history.undo_count} undo · {history.redo_count} redo
        </span>
      </div>
      <ul className="ws-history-list">
        {history.undo?.summary && (
          <li className="ws-history-item is-next">
            <span>Next undo: {historySummary(history.undo.summary)}</span>
            <kbd>Ctrl+Z</kbd>
          </li>
        )}
        {history.redo?.summary && (
          <li className="ws-history-item">
            <span>Next redo: {historySummary(history.redo.summary)}</span>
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
    </>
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
    ? `Undo: ${historySummary(history.undo.summary)} (Ctrl+Z)`
    : "Undo (Ctrl+Z)";
  const redoTitle = history.redo?.summary
    ? `Redo: ${historySummary(history.redo.summary)} (Ctrl+Y)`
    : "Redo (Ctrl+Y)";
  // These stay focusable, so stepping back to the first edit keeps focus here.
  const undoOff = disabled || !history.undo;
  const redoOff = disabled || !history.redo;
  return (
    <div className="ws-history-group" role="group" aria-label="Edit history">
      <button
        type="button"
        className="btn btn-sm btn-quiet ws-history-btn"
        aria-disabled={undoOff || undefined}
        aria-label={undoTitle}
        aria-keyshortcuts="Control+Z"
        title={undoTitle}
        onClick={() => {
          if (!undoOff) undo();
        }}
      >
        <span aria-hidden="true">↶</span>
        {history.undo_count > 0 && (
          <span className="ws-count">{history.undo_count}</span>
        )}
      </button>
      <button
        type="button"
        className="btn btn-sm btn-quiet ws-history-btn"
        aria-disabled={redoOff || undefined}
        aria-label={redoTitle}
        aria-keyshortcuts="Control+Y Control+Shift+Z"
        title={redoTitle}
        onClick={() => {
          if (!redoOff) redo();
        }}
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
        <HistoryList history={history} recentLog={recentLog} />
      </Popover>
    </div>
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
  counts,
  status,
  openCount,
  disabled,
  isDocked,
  issuesOpen,
  onClick,
  onJumpTier,
}: {
  ref: RefObject<HTMLButtonElement | null>;
  result: ValidationResult | null;
  /** What is left once accepted warnings are taken off. */
  counts: FindingCounts | null;
  status: IssuesStatus;
  openCount: number;
  disabled: boolean;
  isDocked: boolean;
  issuesOpen: boolean;
  onClick: () => void;
  onJumpTier: (kind: "error" | "open" | "warning") => void;
}) {
  // The single button and the pill replace each other around every check. Focus
  // that was in the old one goes to the Issues button of the new one.
  const hadFocus = useRef(false);
  const issuesRef = useCallback(
    (node: HTMLButtonElement) => {
      ref.current = node;
      if (hadFocus.current && document.activeElement === document.body)
        node.focus();
      hadFocus.current = false;
      return () => {
        const pill = node.closest(".ws-health-pill") ?? node;
        hadFocus.current = pill.contains(document.activeElement);
        ref.current = null;
      };
    },
    [ref],
  );
  const errors = counts?.toFix ?? 0;
  const warnings = counts?.toCheck ?? 0;
  const issueCount = errors + warnings;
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
        ref={issuesRef}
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
        ref={issuesRef}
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
