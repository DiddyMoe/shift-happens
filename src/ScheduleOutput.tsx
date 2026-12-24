import { lazy, Suspense } from "react";
import { MenuChevron, Popover } from "./Popover";
import type { Weekday } from "./lib/ipc";
import type { Schedule } from "./lib/schedules";

const ExportDialog = lazy(() =>
  import("./ScheduleDocuments").then((m) => ({ default: m.ExportDialog })),
);
const PrintDialog = lazy(() =>
  import("./ScheduleDocuments").then((m) => ({ default: m.PrintDialog })),
);

export type OutputDialogKind = "export" | "print";

/** Export and Print for one explicit schedule. Export saves an Excel or PDF
 * file; Print opens a read-only preview that prints through the OS dialog.
 * The caller owns `open`, so a keyboard shortcut can open a dialog too. */
export function ScheduleOutputActions({
  schedule,
  onReload,
  weekStart,
  disabled = false,
  open,
  onOpenChange: setOpen,
  primary,
  compact = false,
  dialogsOnly = false,
  unsavedNotes,
}: {
  schedule: Schedule;
  onReload: () => void;
  weekStart: Weekday;
  disabled?: boolean;
  open: OutputDialogKind | null;
  onOpenChange: (open: OutputDialogKind | null) => void;
  /** Makes Print… the main action of its row. */
  primary?: "print" | undefined;
  /** Combines Print and Export into one dropdown menu when not primary. */
  compact?: boolean | undefined;
  /** Leaves the buttons to the caller, for example as items of a menu. */
  dialogsOnly?: boolean | undefined;
  unsavedNotes: number;
}) {
  return (
    <>
      {dialogsOnly ? null : compact && primary !== "print" ? (
        <Popover
          label={
            <>
              Share / Print
              <MenuChevron />
            </>
          }
          ariaLabel="Print or export schedule"
          className="btn btn-sm"
          disabled={disabled}
          panelLabel="Print and export options"
          panelClassName="menu"
        >
          <button
            type="button"
            className="menu-item"
            disabled={disabled}
            aria-keyshortcuts="Control+P"
            onClick={() => setOpen("print")}
          >
            <span className="menu-item-label">Print…</span>
            <kbd>Ctrl+P</kbd>
          </button>
          <button
            type="button"
            className="menu-item"
            disabled={disabled}
            onClick={() => setOpen("export")}
          >
            Export to Excel / PDF…
          </button>
        </Popover>
      ) : (
        <>
          <button
            type="button"
            className="btn btn-sm"
            disabled={disabled}
            onClick={() => setOpen("export")}
          >
            Export…
          </button>
          <button
            type="button"
            className={
              primary === "print" ? "btn btn-sm btn-primary" : "btn btn-sm"
            }
            disabled={disabled}
            aria-keyshortcuts="Control+P"
            title="Print (Ctrl+P)"
            onClick={() => setOpen("print")}
          >
            Print…
          </button>
        </>
      )}
      <Suspense
        fallback={
          <span className="status-line" role="status">
            Preparing document…
          </span>
        }
      >
        {open === "export" && (
          <ExportDialog
            onReload={onReload}
            unsavedNotes={unsavedNotes}
            key={JSON.stringify([schedule.id, schedule.revision])}
            schedule={schedule}
            onClose={() => setOpen(null)}
          />
        )}
        {open === "print" && (
          <PrintDialog
            onReload={onReload}
            onExport={() => setOpen("export")}
            unsavedNotes={unsavedNotes}
            key={JSON.stringify([schedule.id, schedule.revision])}
            weekStart={weekStart}
            schedule={schedule}
            onClose={() => setOpen(null)}
          />
        )}
      </Suspense>
    </>
  );
}
