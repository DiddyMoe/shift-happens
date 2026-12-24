import type { ReactNode } from "react";
import { Popover } from "../Popover";
import type { Schedule } from "../lib/schedules";

/** What the new layout's top row keeps in this menu. The classic header has
 * its own buttons for these. */
export interface PlanMenuExtras {
  /** The board's view options. They stay open while they are changed. */
  viewOptions?: ReactNode;
  onPrint: () => void;
  onExport: () => void;
  onFreeStaff?: (() => void) | undefined;
  onHoursBalance: () => void;
  onCompare: () => void;
  onCopyWeek: () => void;
}

/** Less frequent actions for the open plan. What it lists depends on the
 * plan's status: an archived plan shows its details, and Delete… when it
 * was never finalized. */
export function PlanMenu({
  schedule,
  isCurrent,
  canDelete,
  disabled,
  extras,
  onGenerate,
  onRebuild,
  onSetCurrent,
  onClearCurrent,
  onDetails,
  onChanges,
  onAddShift,
  onArchive,
  onDelete,
}: {
  schedule: Schedule;
  isCurrent: boolean;
  /** Only a never-finalized draft can be deleted. */
  canDelete: boolean;
  disabled: boolean;
  extras?: PlanMenuExtras | undefined;
  onGenerate?: (() => void) | undefined;
  onRebuild: () => void;
  onSetCurrent: () => void;
  onClearCurrent: () => void;
  onDetails: () => void;
  onChanges: (source: "final" | "published") => void;
  onAddShift: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const archived = schedule.archived_at !== null;
  const draft = schedule.status === "draft" && !archived;
  const item = (
    label: string,
    action: () => void,
    options: { danger?: boolean; dialog?: boolean; keys?: string } = {},
  ) => (
    <button
      type="button"
      className={options.danger ? "menu-item is-danger" : "menu-item"}
      disabled={disabled}
      aria-haspopup={options.dialog ? "dialog" : undefined}
      onClick={action}
    >
      {options.keys ? (
        <>
          <span className="menu-item-label">{label}</span>
          <kbd>{options.keys}</kbd>
        </>
      ) : (
        label
      )}
    </button>
  );
  return (
    <Popover
      label={
        <>
          ⋯<span className="visually-hidden">More schedule actions</span>
        </>
      }
      ariaLabel="More schedule actions"
      title="More schedule actions"
      className="btn btn-sm"
      panelLabel="More schedule actions"
      panelClassName="menu ws-plan-menu"
    >
      {extras?.viewOptions && (
        <>
          <div data-popover-keep-open="true">{extras.viewOptions}</div>
          <hr className="menu-sep" />
        </>
      )}
      {extras && (
        <>
          <span className="menu-group-label">Print and share</span>
          {item("Print…", extras.onPrint, {
            dialog: true,
            keys: "Ctrl+P",
          })}
          {item("Export to Excel or PDF…", extras.onExport, { dialog: true })}
          <hr className="menu-sep" />
        </>
      )}
      {(draft || onGenerate || extras) && (
        <>
          <span className="menu-group-label">Create &amp; edit</span>
          {draft && item("Add extra shift…", onAddShift, { dialog: true })}
          {extras?.onFreeStaff &&
            item("Free staff", extras.onFreeStaff, { keys: "F" })}
          {draft && item("Lock and rebuild…", onRebuild)}
          {onGenerate && item("New schedule…", onGenerate)}
          {extras && item("Copy a week…", extras.onCopyWeek, { dialog: true })}
          <hr className="menu-sep" />
        </>
      )}
      <span className="menu-group-label">Schedule</span>
      {!archived &&
        (isCurrent
          ? item("Clear current", onClearCurrent)
          : item("Set as current", onSetCurrent))}
      {draft
        ? item("Rename and notes…", onDetails, { dialog: true })
        : item("Schedule details…", onDetails, { dialog: true })}
      {extras &&
        item("Overtime and hours balance…", extras.onHoursBalance, {
          dialog: true,
        })}
      {extras && item("Compare drafts…", extras.onCompare, { dialog: true })}
      {schedule.finalized_once && (
        <>
          <hr className="menu-sep" />
          <span className="menu-group-label">Revision history</span>
          {item("Changes since publication…", () => onChanges("published"), {
            dialog: true,
          })}
          {item("Changes since last final…", () => onChanges("final"), {
            dialog: true,
          })}
        </>
      )}
      {(!archived || canDelete) && (
        <>
          <hr className="menu-sep" />
          <span className="menu-group-label">Lifecycle</span>
          {!archived &&
            item("Archive…", onArchive, { danger: true, dialog: true })}
          {canDelete &&
            item("Delete…", onDelete, { danger: true, dialog: true })}
        </>
      )}
    </Popover>
  );
}
