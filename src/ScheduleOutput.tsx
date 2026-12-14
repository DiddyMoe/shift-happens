import { lazy, Suspense, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MenuChevron, Popover } from "./Popover";
import { useModalDialog } from "./hooks/useModalDialog";
import { trapDialogFocus } from "./lib/dialogFocus";
import type { Weekday } from "./lib/ipc";
import type { Schedule } from "./lib/schedules";

const ExportDialog = lazy(() =>
  import("./ScheduleDocuments").then((m) => ({ default: m.ExportDialog })),
);
const PrintDialog = lazy(() =>
  import("./ScheduleDocuments").then((m) => ({ default: m.PrintDialog })),
);

export function OutputDialog({
  className,
  labelledBy,
  busy,
  onClose,
  children,
}: {
  className: string;
  labelledBy: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useModalDialog();
  return createPortal(
    <dialog
      closedby="any"
      ref={dialog}
      className={className}
      aria-labelledby={labelledBy}
      onKeyDown={trapDialogFocus}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}

export type OutputDialogKind = "export" | "print" | "manager-pdf";

/** Export and Print for one explicit schedule. Export saves an Excel or PDF
 * file; Print opens a read-only preview that prints through the OS dialog.
 * Pass `open` and `onOpenChange` to open a dialog from elsewhere, for
 * example a keyboard shortcut. */
export function ScheduleOutputActions({
  schedule,
  onReload,
  weekStart,
  disabled = false,
  open: controlledOpen,
  onOpenChange,
  primary,
  compact = false,
  unsavedNotes,
}: {
  schedule: Schedule;
  onReload: () => void;
  weekStart: Weekday;
  disabled?: boolean;
  open?: OutputDialogKind | null | undefined;
  onOpenChange?: ((open: OutputDialogKind | null) => void) | undefined;
  /** Makes Print… the main action of its row. */
  primary?: "print" | undefined;
  /** Combines Print and Export into one dropdown menu when not primary. */
  compact?: boolean | undefined;
  unsavedNotes: number;
}) {
  const [ownOpen, setOwnOpen] = useState<OutputDialogKind | null>(null);
  const open = onOpenChange ? (controlledOpen ?? null) : ownOpen;
  const setOpen = onOpenChange ?? setOwnOpen;
  return (
    <>
      {compact && primary !== "print" ? (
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
            aria-keyshortcuts={onOpenChange ? "Control+P" : undefined}
            onClick={() => setOpen("print")}
          >
            <span style={{ flex: 1 }}>Print preview…</span>
            {onOpenChange && <kbd>Ctrl+P</kbd>}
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
            aria-keyshortcuts={onOpenChange ? "Control+P" : undefined}
            title={onOpenChange ? "Print preview (Ctrl+P)" : undefined}
            onClick={() => setOpen("print")}
          >
            Print…
          </button>
        </>
      )}
      <Suspense fallback={<span role="status">Preparing document…</span>}>
        {(open === "export" || open === "manager-pdf") && (
          <ExportDialog
            onReload={onReload}
            managerPdf={open === "manager-pdf"}
            unsavedNotes={unsavedNotes}
            key={JSON.stringify([schedule.id, schedule.revision])}
            schedule={schedule}
            onClose={() => setOpen(null)}
          />
        )}
        {open === "print" && (
          <PrintDialog
            onReload={onReload}
            onManagerPdf={() => setOpen("manager-pdf")}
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
