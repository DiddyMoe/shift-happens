import type { MouseEvent, ReactNode, Ref } from "react";
import { MenuChevron, Popover } from "../Popover";
import { PhoneIcon, RedoIcon, UndoIcon } from "../components/icons";
import { displayLocalDate } from "../lib/localDate";
import type { HistoryState } from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import type { FindingCounts, ValidationResult } from "../lib/validation";
import { historySummary } from "./editSentence";
import { HistoryList, WorkspaceViewSwitcher } from "./PlanHeader";
import { PlanPicker } from "./PlanPicker";
import { PlanTags } from "./PlanTags";
import type { BoardView } from "./useBoardPreferences";
import type { IssuesStatus } from "./useIssues";

/** The new layout's one toolbar row above the schedule. The classic layout
 * uses `PlanHeader` instead. */
export function BoardTopBar({
  ref,
  plan,
  schedules,
  details,
  currentId,
  kind,
  onSwitch,
  onGenerate,
  onImport,
  view,
  history,
  callOff,
  status,
  onClickCapture,
  children,
}: {
  ref: Ref<HTMLHeadingElement>;
  plan: Schedule;
  schedules: readonly Schedule[];
  details: ReadonlyMap<string, string>;
  currentId: string | null;
  kind: "current" | "most_recent" | null;
  onSwitch: () => void;
  onGenerate: () => void;
  onImport: () => void;
  /** Absent until the schedule has loaded. */
  view: { value: BoardView; onChange: (next: BoardView) => void } | undefined;
  /** Absent on a read-only schedule. */
  history: Parameters<typeof HistoryButtons>[0] | undefined;
  /** Absent where a call-off cannot be recorded. */
  callOff: { open: boolean; onClick: () => void } | undefined;
  status: Parameters<typeof StatusButton>[0];
  /** Sees every click on the right half first and can hold it back. */
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
  /** The main button and the "⋯" menu. */
  children: ReactNode;
}) {
  const detail = details.get(plan.id);
  const dates = `${displayLocalDate(plan.start_date)} – ${displayLocalDate(plan.end_date)}`;
  return (
    <header className="ws-top">
      <div className="ws-top-group">
        <h1 id="page-title" ref={ref} tabIndex={-1} className="visually-hidden">
          {plan.name}
          {detail && " · " + detail}
        </h1>
        <PlanPicker
          schedules={schedules}
          details={details}
          openId={plan.id}
          currentId={currentId}
          onSwitch={onSwitch}
          onGenerate={onGenerate}
          onImport={onImport}
          triggerClassName="btn ws-top-picker"
          triggerTitle={[plan.name, detail, dates].filter(Boolean).join(" · ")}
          triggerLabel={
            <>
              {kind === "current" && (
                <span
                  className="ws-status-dot is-current"
                  title="Current schedule"
                  aria-hidden="true"
                />
              )}
              <span className="ws-top-picker-name">{plan.name}</span>
              <MenuChevron />
            </>
          }
        />
        <span className="ws-top-tags">
          {kind === "most_recent" && <span className="tag">Most recent</span>}
          <PlanTags schedule={plan} current={false} />
        </span>
        {detail && <span className="ws-top-detail fine-print">{detail}</span>}
        {view && (
          <WorkspaceViewSwitcher view={view.value} onChange={view.onChange} />
        )}
      </div>
      <div
        className="ws-top-group is-actions"
        role="group"
        aria-label="Schedule actions"
        onClickCapture={onClickCapture}
      >
        {history && <HistoryButtons {...history} />}
        {callOff && (
          <button
            type="button"
            className="btn ws-top-calloff"
            title="Someone cannot come in: find who can take the shift"
            data-call-off=""
            aria-pressed={callOff.open}
            onClick={callOff.onClick}
          >
            <PhoneIcon />
            Call-off
          </button>
        )}
        <StatusButton {...status} />
        {children}
      </div>
    </header>
  );
}

/** Undo and redo stay focusable while they cannot be used, so pressing one
 * repeatedly by keyboard never drops focus after the last step. */
function HistoryButtons({
  state,
  recentLog,
  disabled,
  undo,
  redo,
}: {
  state: HistoryState;
  recentLog: readonly { action: string; time: string }[];
  disabled: boolean;
  undo: () => void;
  redo: () => void;
}) {
  const undoTitle = state.undo?.summary
    ? `Undo: ${historySummary(state.undo.summary)} (Ctrl+Z)`
    : "Nothing to undo (Ctrl+Z)";
  const redoTitle = state.redo?.summary
    ? `Redo: ${historySummary(state.redo.summary)} (Ctrl+Y)`
    : "Nothing to redo (Ctrl+Y)";
  const undoOff = disabled || !state.undo;
  const redoOff = disabled || !state.redo;
  return (
    <div className="ws-top-history" role="group" aria-label="Edit history">
      <button
        type="button"
        className="btn btn-quiet"
        aria-disabled={undoOff || undefined}
        aria-label={undoTitle}
        aria-keyshortcuts="Control+Z"
        title={undoTitle}
        onClick={() => {
          if (!undoOff) undo();
        }}
      >
        <UndoIcon />
      </button>
      <button
        type="button"
        className="btn btn-quiet"
        aria-disabled={redoOff || undefined}
        aria-label={redoTitle}
        aria-keyshortcuts="Control+Y Control+Shift+Z"
        title={redoTitle}
        onClick={() => {
          if (!redoOff) redo();
        }}
      >
        <RedoIcon />
      </button>
      <Popover
        label={<MenuChevron />}
        className="btn btn-quiet ws-top-history-list"
        ariaLabel="Recent edits"
        title="Recent edits"
        panelLabel="Recent edits"
        panelClassName="ws-history-popover"
      >
        <HistoryList history={state} recentLog={recentLog} />
      </Popover>
    </div>
  );
}

/** One button in two halves: the open shifts, and everything else the rule
 * check found. It says so when that check is running, failed or cut short. */
function StatusButton({
  ref,
  openCount,
  isEmpty,
  check,
  counts,
  result,
  disabled,
  isDocked,
  issuesOpen,
  onNextOpen,
  onIssues,
}: {
  /** The right half, which opens the issues. */
  ref: Ref<HTMLButtonElement>;
  /** Null until the schedule has loaded. */
  openCount: number | null;
  /** The schedule has loaded and holds no shifts at all. */
  isEmpty: boolean;
  check: IssuesStatus;
  /** What is left once accepted warnings are taken off. */
  counts: FindingCounts | null;
  result: ValidationResult | null;
  disabled: boolean;
  isDocked: boolean;
  issuesOpen: boolean;
  onNextOpen: () => void;
  onIssues: () => void;
}) {
  const open = openCount ?? 0;
  const errors = counts?.toFix ?? 0;
  const others = counts?.toCheck ?? 0;
  const partial = result !== null && (!result.complete || result.truncated);
  let text: string;
  let title: string;
  switch (check) {
    case "checking":
      text = "Checking…";
      title = "Checking the schedule against the rules";
      break;
    case "failed":
      text = "Could not check";
      title = "The rule check failed. Open the issues to try again.";
      break;
    case "idle":
      text = "Check rules";
      title = "Check the schedule against the rules";
      break;
    case "done":
      if (errors + others > 0) {
        const more = partial ? "+" : "";
        text =
          errors > 0
            ? `${errors} to fix${others > 0 ? `, ${others}${more} to check` : more}`
            : `${others}${more} to check`;
        title = `${errors > 0 ? `${plural(errors, "problem")} must be fixed before finalizing. ` : ""}Open the issues.`;
      } else {
        text = partial ? "Not fully checked" : "Nothing to check";
        title = "Open the issues";
      }
      if (partial) title = `Not everything could be checked. ${title}`;
      break;
  }
  const done = check === "done";
  const state = done
    ? errors > 0
      ? " is-error"
      : others > 0 || partial
        ? " is-warn"
        : ""
    : check === "failed"
      ? " is-error"
      : "";
  return (
    <div
      className={`ws-top-status${open > 0 || state ? " has-work" : ""}`}
      role="group"
      aria-label="Schedule status"
    >
      <button
        type="button"
        className={open > 0 ? "is-open" : undefined}
        disabled={disabled}
        aria-disabled={open === 0}
        title={open > 0 ? "Go to the next open shift" : undefined}
        onClick={open > 0 ? onNextOpen : undefined}
      >
        {openCount === null
          ? "…"
          : open > 0
            ? `${open} open`
            : isEmpty
              ? "No shifts"
              : "All filled"}
      </button>
      <button
        ref={ref}
        type="button"
        className={state.trim() || undefined}
        disabled={disabled}
        aria-pressed={isDocked ? issuesOpen : undefined}
        aria-haspopup={isDocked ? undefined : "dialog"}
        title={title}
        onClick={onIssues}
      >
        {text}
      </button>
    </div>
  );
}
