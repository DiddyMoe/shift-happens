import { Popover } from "../Popover";
import { canDeleteSchedule, type Schedule } from "../lib/schedules";
import type { ScheduleActions } from "./scheduleActions";

/** Everything that can be done to one schedule without opening it. */
export function ScheduleRowMenu({
  schedule,
  label,
  isCurrent,
  hasTwin,
  actions,
}: {
  schedule: Schedule;
  /** Tells this schedule apart from others in the same list. */
  label: string;
  isCurrent: boolean;
  /** Another active draft covers the same dates. */
  hasTwin: boolean;
  actions: ScheduleActions;
}) {
  const archived = schedule.archived_at !== null;
  const draft = schedule.status === "draft" && !archived;
  const final = schedule.status === "final" && !archived;
  const unpublished = final && !schedule.published_on;
  const canDelete = canDeleteSchedule(schedule);
  const item = (
    text: string,
    action: () => void,
    options: { danger?: boolean; dialog?: boolean } = {},
  ) => (
    <button
      type="button"
      className={options.danger ? "menu-item is-danger" : "menu-item"}
      disabled={actions.busy}
      aria-haspopup={options.dialog ? "dialog" : undefined}
      onClick={action}
    >
      {text}
    </button>
  );
  return (
    <Popover
      label={<span aria-hidden="true">⋯</span>}
      ariaLabel={`More actions for ${label}`}
      className="btn btn-quiet yr-more"
      panelLabel={`Actions for ${label}`}
      panelClassName="menu"
    >
      {!archived &&
        (isCurrent
          ? item("Clear current", () => actions.clearCurrent())
          : item("Set as current", () => actions.setCurrent(schedule)))}
      {item(
        draft ? "Rename and notes…" : "Schedule details…",
        () => actions.open("details", schedule),
        { dialog: true },
      )}
      {draft &&
        hasTwin &&
        item("Compare with the same dates…", () => actions.compare(schedule), {
          dialog: true,
        })}
      {unpublished &&
        item(
          "Record publication…",
          () => actions.changes(schedule, "published"),
          { dialog: true },
        )}
      {final &&
        item("Reopen as draft…", () => actions.open("reopen", schedule), {
          dialog: true,
        })}
      {schedule.finalized_once && (
        <>
          <hr className="menu-sep" />
          {!unpublished &&
            item(
              "Changes since publication…",
              () => actions.changes(schedule, "published"),
              { dialog: true },
            )}
          {item(
            "Changes since last final…",
            () => actions.changes(schedule, "final"),
            { dialog: true },
          )}
        </>
      )}
      {(!archived || canDelete) && (
        <>
          <hr className="menu-sep" />
          {!archived &&
            item("Archive…", () => actions.open("archive", schedule), {
              danger: true,
              dialog: true,
            })}
          {canDelete &&
            item("Delete…", () => actions.remove(schedule), {
              danger: true,
              dialog: true,
            })}
        </>
      )}
    </Popover>
  );
}
