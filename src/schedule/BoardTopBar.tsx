import type { MouseEvent, ReactNode, Ref } from "react";
import { MenuChevron, Popover } from "../Popover";
import { PhoneIcon, RedoIcon, UndoIcon } from "../components/icons";
import { displayLocalDate } from "../lib/localDate";
import type { HistoryState } from "../lib/scheduleEditor";
import type { Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import type { FindingCounts, ValidationResult } from "../lib/validation";
import { historySummary } from "./editSentence";
import { PlanPicker } from "./PlanPicker";
import { PlanTags } from "./PlanTags";
import type { BoardView } from "./useBoardPreferences";
import type { IssuesStatus } from "./useIssues";

const VIEW_CHOICES: readonly (readonly [BoardView, string, string])[] = [
  ["employees", "Staff", "View schedule by staff member"],
  ["positions", "Positions", "View schedule by department position"],
  ["handoff", "Handoff", "View 24-hour clinical handoff console"],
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

/** What Undo and Redo would do next, and the latest edits in this session. */
export function HistoryList({
  history,
  recentLog,
  onOpenTimeline,
}: {
  history: HistoryState;
  recentLog: readonly { action: string; time: string }[];
  onOpenTimeline?: (() => void) | undefined;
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
      {onOpenTimeline && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={history.undo_count + history.redo_count === 0}
          title={
            history.undo_count + history.redo_count === 0
              ? "Make an edit first to open the edit timeline"
              : "Open visual edit timeline and checkpoints"
          }
          onClick={onOpenTimeline}
        >
          Open edit timeline &amp; checkpoints
        </button>
      )}
    </>
  );
}

/** The unified slim toolbar row above the schedule workspace. */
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
  viewMenu,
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
  view: { value: BoardView; onChange: (next: BoardView) => void } | undefined;
  /** Dedicated View popover button (keeps view toggles separate from lifecycle menu). */
  viewMenu?: ReactNode | undefined;
  history: Parameters<typeof HistoryButtons>[0] | undefined;
  callOff: { open: boolean; onClick: () => void } | undefined;
  status: Parameters<typeof StatusButton>[0];
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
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
        <span className="ws-top-dates fine-print" title={dates}>
          {dates}
        </span>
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
        {viewMenu && (
          <Popover
            label={
              <>
                View <MenuChevron />
              </>
            }
            className="btn btn-sm"
            title="Board display, overlays, and filters"
            panelLabel="Board view options"
            panelClassName="menu ws-view-popover"
          >
            <div data-popover-keep-open="true">{viewMenu}</div>
          </Popover>
        )}
        {children}
      </div>
    </header>
  );
}

function HistoryButtons({
  state,
  recentLog,
  disabled,
  undo,
  redo,
  onOpenTimeline,
}: {
  state: HistoryState;
  recentLog: readonly { action: string; time: string }[];
  disabled: boolean;
  undo: () => void;
  redo: () => void;
  onOpenTimeline?: (() => void) | undefined;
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
        ariaLabel="Recent edits and timeline"
        title="Recent edits and edit timeline"
        panelLabel="Recent edits"
        panelClassName="ws-history-popover"
      >
        <HistoryList
          history={state}
          recentLog={recentLog}
          onOpenTimeline={onOpenTimeline}
        />
      </Popover>
    </div>
  );
}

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
  ref: Ref<HTMLButtonElement>;
  openCount: number | null;
  isEmpty: boolean;
  check: IssuesStatus;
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
