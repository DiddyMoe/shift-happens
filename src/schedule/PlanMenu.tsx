import { Popover } from "../Popover";
import type { Schedule } from "../lib/schedules";

/** Less frequent actions for the open plan. What it lists depends on the
 * plan's status: an archived plan shows its details, and Delete… when it
 * was never finalized. */
export function PlanMenu({
  schedule,
  isCurrent,
  canDelete,
  disabled,
  onGenerate,
  onSetCurrent,
  onClearCurrent,
  onDetails,
  onChanges,
  onCallOff,
  onAddShift,
  onArchive,
  onDelete,
}: {
  schedule: Schedule;
  isCurrent: boolean;
  /** Only a never-finalized draft can be deleted. */
  canDelete: boolean;
  disabled: boolean;
  onGenerate?: (() => void) | undefined;
  onSetCurrent: () => void;
  onClearCurrent: () => void;
  onDetails: () => void;
  onChanges: (source: "final" | "published") => void;
  onCallOff: () => void;
  onAddShift: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const archived = schedule.archived_at !== null;
  const draft = schedule.status === "draft" && !archived;
  const item = (
    label: string,
    action: () => void,
    options: { danger?: boolean; dialog?: boolean } = {},
  ) => (
    <button
      type="button"
      className={options.danger ? "menu-item is-danger" : "menu-item"}
      disabled={disabled}
      aria-haspopup={options.dialog ? "dialog" : undefined}
      onClick={action}
    >
      {label}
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
      panelLabel="More schedule actions"
      panelClassName="menu"
    >
      {!archived && item("Cover a call-off…", onCallOff, { dialog: true })}
      {draft && item("Add a shift…", onAddShift, { dialog: true })}
      {onGenerate && (
        <>
          {item("Generate new draft…", onGenerate, { dialog: true })}
          <hr className="menu-sep" />
        </>
      )}
      {!archived &&
        (isCurrent
          ? item("Clear current", onClearCurrent)
          : item("Set as current", onSetCurrent))}
      {schedule.finalized_once && (
        <>
          {item("Changes since publication…", () => onChanges("published"), {
            dialog: true,
          })}
          {item("Changes since last final…", () => onChanges("final"), {
            dialog: true,
          })}
        </>
      )}
      {draft
        ? item("Rename and notes…", onDetails, { dialog: true })
        : item("Schedule details…", onDetails, { dialog: true })}
      {(!archived || canDelete) && <hr className="menu-sep" />}
      {!archived && item("Archive…", onArchive, { danger: true, dialog: true })}
      {canDelete && item("Delete…", onDelete, { danger: true, dialog: true })}
    </Popover>
  );
}
