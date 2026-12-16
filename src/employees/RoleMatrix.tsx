import { useMemo, useState } from "react";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import {
  employeeData,
  employmentLabels,
  updateEmployee,
  type Employee,
  type EmployeeData,
} from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import { isActive } from "../lib/records";
import {
  archivePositionRestriction,
  createPositionRestriction,
  listPositionRestrictions,
  listPositions,
  type PositionRestriction,
} from "../lib/positionsCoverage";
import { LoadError, RecordFeedback, SaveStatusPill } from "../RecordControls";

type CapKey =
  | "can_work_day_shift"
  | "can_work_evening_shift"
  | "can_work_night_shift"
  | "can_work_weekends"
  | "can_work_holidays"
  | "can_work_ortho_or";

const CAP_COLS: readonly { key: CapKey; short: string; label: string }[] = [
  { key: "can_work_day_shift", short: "Day", label: "Day shifts" },
  { key: "can_work_evening_shift", short: "Eve", label: "Evening shifts" },
  { key: "can_work_night_shift", short: "Night", label: "Night shifts" },
  { key: "can_work_weekends", short: "Wknd", label: "Weekends" },
  { key: "can_work_holidays", short: "Hol", label: "Holidays" },
  { key: "can_work_ortho_or", short: "OR", label: "ORTHO & OR" },
];

export function RoleMatrix({
  employees,
  label,
  onSelectEmployee,
  onEmployeesChanged,
  reloading,
}: {
  employees: readonly Employee[];
  label: (id: string, fallback: string) => string;
  onSelectEmployee: (employee: Employee) => void;
  onEmployeesChanged: () => void;
  /** True until `employees` holds the revisions the last save produced. */
  reloading: boolean;
}) {
  const [busyCell, setBusyCell] = useState<string | null>(null);
  const [localPatch, setLocalPatch] = useState<{
    base: Map<string, PositionRestriction> | null;
    entries: Map<string, PositionRestriction | null>;
  }>({ base: null, entries: new Map() });
  const mutation = useRecordMutation();
  const { feedback, setFeedback, run } = mutation;

  const editableEmployees = useMemo(
    () => employees.filter(isActive),
    [employees],
  );
  const employeeIdsKey = useMemo(
    () => editableEmployees.map((e) => e.id).join(","),
    [editableEmployees],
  );

  const positions = useCommandQuery("active-positions", () =>
    listPositions("active"),
  );
  const restrictions = useAsyncQuery(employeeIdsKey, async () => {
    const entries = await Promise.all(
      editableEmployees.map(async (emp) =>
        readCommandResult(await listPositionRestrictions(emp.id, "active")),
      ),
    );
    const map = new Map<string, PositionRestriction>();
    for (const list of entries) {
      for (const r of list) {
        if (r.restriction_type === "cannot_work" && !r.archived_at) {
          map.set(`${r.employee_id}|${r.shift_position_id}`, r);
        }
      }
    }
    return map;
  });

  useOtherScreenChanges(() => {
    positions.reload();
    restrictions.reload();
  });

  const activePositions = positions.data ?? [];
  const restrictionMap = useMemo(() => {
    const base = restrictions.data ?? new Map<string, PositionRestriction>();
    if (localPatch.base !== restrictions.data || localPatch.entries.size === 0)
      return base;
    const next = new Map(base);
    for (const [k, v] of localPatch.entries) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    return next;
  }, [restrictions.data, localPatch]);
  const loading = positions.loading || restrictions.loading;
  const error = positions.error || restrictions.error;

  function toggleCapability(emp: Employee, capKey: CapKey, capLabel: string) {
    if (mutation.busy || reloading) return;
    const cellKey = `${emp.id}|cap|${capKey}`;
    setBusyCell(cellKey);
    const nextVal = !emp[capKey];
    const data: EmployeeData = { ...employeeData(emp), [capKey]: nextVal };
    void run(() => updateEmployee(emp, data), {
      success: `${emp.display_name}: ${capLabel} ${nextVal ? "enabled" : "disabled"}.`,
      onSuccess: () => {
        setBusyCell(null);
        onEmployeesChanged();
      },
      onFailure: () => setBusyCell(null),
    });
  }

  /** Clear the busy cell and show the saved toggle until the next full read. */
  function patchRestriction(key: string, value: PositionRestriction | null) {
    setBusyCell(null);
    setLocalPatch((prev) => {
      const entries =
        prev.base === restrictions.data
          ? new Map(prev.entries)
          : new Map<string, PositionRestriction | null>();
      entries.set(key, value);
      return { base: restrictions.data ?? null, entries };
    });
  }

  function togglePositionEligibility(
    emp: Employee,
    positionId: string,
    positionName: string,
  ) {
    if (mutation.busy || restrictions.loading) return;
    const key = `${emp.id}|${positionId}`;
    const existing = restrictionMap.get(key);
    setBusyCell(key);
    if (existing) {
      void run(() => archivePositionRestriction(existing), {
        success: `${emp.display_name} can now work ${positionName}.`,
        onSuccess: () => patchRestriction(key, null),
        onFailure: () => setBusyCell(null),
      });
    } else {
      void run(
        () =>
          createPositionRestriction(emp.id, {
            shift_position_id: positionId,
            restriction_type: "cannot_work",
            active_status: "active",
            notes: null,
          }),
        {
          success: `Restricted ${emp.display_name} from ${positionName}.`,
          onSuccess: (created) => patchRestriction(key, created),
          onFailure: () => setBusyCell(null),
        },
      );
    }
  }

  return (
    <div className="role-matrix-section">
      <div className="role-matrix-bar">
        <p className="field-help" style={{ margin: 0 }}>
          Click any cell to toggle shift capabilities or role eligibility across
          active staff. Click a staff name to open their full profile.
        </p>
        <div className="role-matrix-legend">
          {mutation.busy ? (
            <span className="tag tag-muted" role="status" aria-live="polite">
              Saving…
            </span>
          ) : (
            <SaveStatusPill dirty={false} feedback={feedback} />
          )}
          <span>
            <span className="rm-dot is-yes" aria-hidden="true">
              ✓
            </span>{" "}
            Eligible
          </span>
          <span>
            <span className="rm-dot is-off" aria-hidden="true">
              —
            </span>{" "}
            Off
          </span>
          <span>
            <span className="rm-dot is-no" aria-hidden="true">
              ⊘
            </span>{" "}
            Restricted
          </span>
        </div>
      </div>

      <RecordFeedback
        errorsOnly
        feedback={feedback}
        busy={mutation.busy}
        onReload={() => {
          setFeedback(null);
          setLocalPatch({ base: null, entries: new Map() });
          positions.reload();
          restrictions.reload();
          onEmployeesChanged();
        }}
        reloadLabel="Reload matrix"
      />

      {error && (
        <LoadError
          message={error}
          onRetry={() => {
            positions.reload();
            restrictions.reload();
          }}
        />
      )}

      {loading && !editableEmployees.length ? (
        <p className="status-line" role="status">
          Loading role matrix…
        </p>
      ) : editableEmployees.length === 0 ? (
        <div className="empty">
          <h2>No active employees to display</h2>
          <p>
            Switch status filters to Active/Current or add an employee to manage
            role eligibility here.
          </p>
        </div>
      ) : (
        <div
          className="role-matrix-wrap"
          role="region"
          aria-label="Department role and capability eligibility matrix"
        >
          <table className="role-matrix-table">
            <thead>
              <tr className="rm-group-row">
                <th scope="col" className="rm-staff-col rm-group-head">
                  Active staff
                </th>
                <th
                  scope="colgroup"
                  colSpan={CAP_COLS.length}
                  className="rm-group-head rm-group-end"
                >
                  Shift &amp; day capabilities
                </th>
                {activePositions.length > 0 && (
                  <th
                    scope="colgroup"
                    colSpan={activePositions.length}
                    className="rm-group-head"
                  >
                    Positions
                  </th>
                )}
              </tr>
              <tr>
                <th scope="col" className="rm-staff-col">
                  Staff ({editableEmployees.length})
                </th>
                {CAP_COLS.map((cap, idx) => (
                  <th
                    key={cap.key}
                    scope="col"
                    title={cap.label}
                    className={
                      idx === CAP_COLS.length - 1 ? "rm-group-end" : undefined
                    }
                  >
                    {cap.short}
                  </th>
                ))}
                {activePositions.map((pos) => (
                  <th
                    key={pos.id}
                    scope="col"
                    title={pos.name}
                    className="rm-pos-col"
                  >
                    {pos.display_label?.trim() || pos.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {editableEmployees.map((emp) => {
                const empLabel = label(emp.id, emp.display_name);
                return (
                  <tr key={emp.id}>
                    <th scope="row" className="rm-staff-head">
                      <button
                        type="button"
                        className="rm-staff-link"
                        onClick={() => onSelectEmployee(emp)}
                      >
                        <span className="rm-staff-name">{empLabel}</span>
                        <span className="rm-staff-type">
                          {employmentLabels[emp.employment_type]}
                        </span>
                      </button>
                    </th>
                    {CAP_COLS.map((cap, idx) => {
                      const allowed = emp[cap.key];
                      const isBusy = busyCell === `${emp.id}|cap|${cap.key}`;
                      return (
                        <td
                          key={cap.key}
                          className={
                            idx === CAP_COLS.length - 1
                              ? "rm-group-end"
                              : undefined
                          }
                        >
                          <button
                            type="button"
                            className={`rm-cell-btn${allowed ? " is-yes" : " is-off"}`}
                            aria-disabled={mutation.busy || reloading}
                            aria-pressed={allowed}
                            aria-label={`${empLabel} · ${cap.label}`}
                            title={`${empLabel} · ${cap.label} (click to ${allowed ? "disable" : "enable"})`}
                            onClick={() =>
                              toggleCapability(emp, cap.key, cap.label)
                            }
                          >
                            {isBusy ? "…" : allowed ? "✓" : "—"}
                          </button>
                        </td>
                      );
                    })}
                    {activePositions.map((pos) => {
                      const key = `${emp.id}|${pos.id}`;
                      const restricted = restrictionMap.has(key);
                      const isBusy = busyCell === key;
                      const posName = pos.display_label?.trim() || pos.name;
                      return (
                        <td key={pos.id}>
                          <button
                            type="button"
                            className={`rm-cell-btn${restricted ? " is-no" : " is-yes"}`}
                            aria-disabled={
                              mutation.busy || restrictions.loading
                            }
                            aria-pressed={!restricted}
                            aria-label={`${empLabel} · ${posName}: ${restricted ? "Restricted" : "Eligible"}`}
                            title={
                              restricted
                                ? `${empLabel} cannot work ${posName} (click to allow)`
                                : `${empLabel} can work ${posName} (click to restrict)`
                            }
                            onClick={() =>
                              togglePositionEligibility(emp, pos.id, posName)
                            }
                          >
                            {isBusy ? "…" : restricted ? "⊘" : "✓"}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" className="rm-staff-head">
                  Eligible staff
                </th>
                {CAP_COLS.map((cap, idx) => {
                  const count = editableEmployees.filter(
                    (e) => e[cap.key],
                  ).length;
                  return (
                    <td
                      key={cap.key}
                      className={`rm-foot-count${idx === CAP_COLS.length - 1 ? " rm-group-end" : ""}${count <= 1 ? " is-low" : ""}`}
                    >
                      {count <= 1 && <span aria-hidden="true">▲ </span>}
                      {count}
                      {count <= 1 && (
                        <span className="visually-hidden"> (low)</span>
                      )}
                    </td>
                  );
                })}
                {activePositions.map((pos) => {
                  const count = editableEmployees.filter(
                    (e) => !restrictionMap.has(`${e.id}|${pos.id}`),
                  ).length;
                  return (
                    <td
                      key={pos.id}
                      className={`rm-foot-count${count <= 1 ? " is-low" : ""}`}
                    >
                      {count <= 1 && <span aria-hidden="true">▲ </span>}
                      {count}
                      {count <= 1 && (
                        <span className="visually-hidden"> (low)</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
