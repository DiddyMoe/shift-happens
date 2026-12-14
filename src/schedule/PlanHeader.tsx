import type { Ref } from "react";
import { MenuChevron } from "../Popover";
import { displayLocalDate } from "../lib/localDate";
import type { HistoryState } from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
import type { ValidationResult } from "../lib/validation";
import { PlanPicker } from "./PlanPicker";
import { PlanTags } from "./PlanTags";
import type { IssuesStatus } from "./useIssues";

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
              <span className="ws-title-picker-text">{plan.name}</span>
              <MenuChevron />
            </>
          }
        />
        <span className="ws-kind">
          {kind === "current" && (
            <span className="tag tag-current">Current</span>
          )}
          {kind === "most_recent" && <span className="tag">Most recent</span>}
          <PlanTags schedule={plan} current={false} />
        </span>
        <span className="ws-date-inline display">
          {displayLocalDate(plan.start_date)} –{" "}
          {displayLocalDate(plan.end_date)}
        </span>
        {planDetail && <span className="fine-print">{planDetail}</span>}
        {final && <span className="ws-readonly-hint">Read-only (Final)</span>}
        {archived && (
          <span className="ws-readonly-hint">Read-only (Archived)</span>
        )}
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
        className="btn btn-sm"
        disabled={disabled || !history.undo}
        aria-label={undoTitle}
        aria-keyshortcuts="Control+Z"
        title={undoTitle}
        onClick={undo}
      >
        <span aria-hidden="true">↶</span>
        <span>Undo</span>
        {history.undo_count > 0 && (
          <span className="ws-count">{history.undo_count}</span>
        )}
      </button>
      <button
        type="button"
        className="btn btn-sm"
        disabled={disabled || !history.redo}
        aria-label={redoTitle}
        aria-keyshortcuts="Control+Y Control+Shift+Z"
        title={redoTitle}
        onClick={redo}
      >
        <span aria-hidden="true">↷</span>
        <span>Redo</span>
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

export function ReviewIssuesButton({
  ref,
  result,
  status,
  openCount,
  disabled,
  isDocked,
  issuesOpen,
  onClick,
}: {
  ref: Ref<HTMLButtonElement>;
  result: ValidationResult | null;
  status: IssuesStatus;
  openCount: number;
  disabled: boolean;
  isDocked: boolean;
  issuesOpen: boolean;
  onClick: () => void;
}) {
  const issueCount = (result?.error_count ?? 0) + (result?.warning_count ?? 0);
  const issuesLabel =
    status === "checking"
      ? "Review issues · Checking"
      : status === "failed"
        ? "Review issues · Check failed"
        : status === "idle"
          ? "Review issues · Not checked"
          : !result?.complete || result.truncated
            ? `Review issues · Incomplete check · ${plural(issueCount, "finding", "findings")} returned · ${plural(openCount, "open shift", "open shifts")} on the schedule`
            : `Review issues · ${plural(issueCount, "finding", "findings")} across the schedule · ${plural(openCount, "open shift", "open shifts")} · ${plural(Math.max(0, result.warning_count - openCount), "rule warning", "rule warnings")} · ${plural(result.error_count, "blocking error", "blocking errors")}`;

  return (
    <button
      ref={ref}
      type="button"
      className="btn btn-sm ws-issues"
      disabled={disabled}
      aria-pressed={isDocked ? issuesOpen : undefined}
      aria-haspopup={isDocked ? undefined : "dialog"}
      aria-label={issuesLabel}
      title={issuesLabel}
      onClick={onClick}
    >
      Review issues
      <span className="ws-issues-status" aria-hidden="true">
        {status === "checking" && "…"}
        {status === "failed" && "failed"}
        {status === "idle" && "check"}
        {status === "done" && result && (
          <span
            className={`ws-issue ${result.error_count ? "is-error" : issueCount || !result.complete || result.truncated ? "is-warn" : "is-ok"}`}
          >
            {issueCount}
            {(!result.complete || result.truncated) && "+"}
          </span>
        )}
      </span>
    </button>
  );
}
