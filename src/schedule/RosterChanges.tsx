import { useMemo } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { employeeLabel, positionLabel } from "../lib/board";
import { desktopInvoke } from "../lib/ipc";
import type { Schedule, Assignment } from "../lib/schedules";
import { LoadError } from "../RecordControls";
import { OutputDialog } from "../ScheduleOutput";

interface PreviousSlot {
  assignment_id: string;
  employee_id: string | null;
  employee_name: string | null;
  final_revision: number;
}

function summarize(
  previous: PreviousSlot[],
  assignments: readonly Assignment[],
) {
  const bySlot = new Map(previous.map((slot) => [slot.assignment_id, slot]));
  if (bySlot.size !== assignments.length) return null;
  const groups = new Map<
    string | null,
    { label: string; removed: Assignment[]; added: Assignment[] }
  >();
  function person(id: string | null, label: string | null) {
    const group = groups.get(id) ?? {
      label: label ?? "Employee",
      removed: [],
      added: [],
    };
    groups.set(id, group);
    return group;
  }
  let changed = 0;
  for (const row of assignments) {
    const old = bySlot.get(row.id);
    if (!old) return null;
    if (old.employee_id === row.assigned_employee_id) continue;
    changed++;
    if (old.employee_id)
      person(old.employee_id, old.employee_name).removed.push(row);
    if (row.assigned_employee_id)
      person(row.assigned_employee_id, employeeLabel(row)).added.push(row);
    else person(null, "Newly open shifts").added.push(row);
  }
  return {
    changed,
    groups: [...groups].sort(([a, x], [b, y]) =>
      a === null ? -1 : b === null ? 1 : x.label.localeCompare(y.label),
    ),
  };
}
function shifts(rows: Assignment[]) {
  return rows.length
    ? rows.map((row) => (
        <div key={row.id}>
          {row.actual_start_datetime.slice(0, 16).replace("T", " ")}–
          {row.actual_end_datetime.slice(0, 10) ===
          row.actual_start_datetime.slice(0, 10)
            ? row.actual_end_datetime.slice(11, 16)
            : row.actual_end_datetime.slice(0, 16).replace("T", " ")}{" "}
          · {positionLabel(row)}
        </div>
      ))
    : "—";
}

export function RosterChanges({
  schedule,
  assignments,
  onClose,
}: {
  schedule: Schedule;
  assignments: readonly Assignment[];
  onClose: () => void;
}) {
  const result = useCommandQuery(`${schedule.id}:${schedule.revision}`, () =>
    desktopInvoke<PreviousSlot[]>("get_reopened_roster", {
      request: { id: schedule.id },
    }),
  );
  const previous = result.data;
  const report = useMemo(
    () => (previous?.length ? summarize(previous, assignments) : null),
    [previous, assignments],
  );
  const ready = !!report && !result.loading && !result.error && !result.stale;
  return (
    <OutputDialog
      className="print-dialog"
      labelledBy="change-title"
      busy={false}
      onClose={onClose}
    >
      <div className="print-dialog-bar">
        <h2 id="change-title">Changes since last final</h2>
        <div className="cluster">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!ready}
            onClick={() => window.print()}
          >
            Print changes…
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <div className="print-dialog-body">
        {result.loading ? (
          <p role="status">Comparing assignments…</p>
        ) : result.error ? (
          <LoadError message={result.error} onRetry={result.reload} />
        ) : !previous?.length ? (
          <p className="notice notice-info">
            No earlier final roster was captured. Reopening a final schedule now
            saves its assignments for comparison.
          </p>
        ) : !report ? (
          <p className="notice notice-error">
            The shift list changed. Reopen this schedule before comparing.
          </p>
        ) : (
          <article className="schedule-print-preview">
            <header className="schedule-print-header">
              <h2>{schedule.name} · Assignment changes</h2>
              <p>
                {schedule.start_date} – {schedule.end_date} · Final revision{" "}
                {previous[0]?.final_revision} to {schedule.status} revision{" "}
                {schedule.revision} · {report.changed} changed{" "}
                {report.changed === 1 ? "slot" : "slots"}
              </p>
            </header>
            {report.changed === 0 ? (
              <p>Assignments match the earlier final roster.</p>
            ) : (
              <div className="print-table-scroll">
                <table className="schedule-print-table change-sheet">
                  <thead>
                    <tr>
                      <th scope="col">Staff</th>
                      <th scope="col">Removed from previous final</th>
                      <th scope="col">Added to current roster</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.groups.map(([id, g]) => (
                      <tr key={id ?? "open"}>
                        <th scope="row">{g.label}</th>
                        <td>{shifts(g.removed)}</td>
                        <td>{shifts(g.added)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>
        )}
      </div>
    </OutputDialog>
  );
}
