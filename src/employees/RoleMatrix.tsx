import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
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

/** Rows that PageUp and PageDown move through. */
const PAGE_ROWS = 10;

/** A grid position: staff rows, then the totals row; the staff column, then
 * capabilities, then positions. Header rows are not part of the grid. */
interface GridPosition {
  r: number;
  c: number;
}

function gridCell(table: HTMLTableElement, { r, c }: GridPosition) {
  const body = table.tBodies[0];
  if (!body) return null;
  const row = r < body.rows.length ? body.rows[r] : table.tFoot?.rows[0];
  return row?.cells[c] ?? null;
}

/** A cell's control takes focus; a cell without one takes focus itself. */
function focusTarget(cell: HTMLTableCellElement): HTMLElement {
  return cell.querySelector("button") ?? cell;
}

function gridPosition(
  table: HTMLTableElement,
  target: EventTarget,
): GridPosition | null {
  if (!(target instanceof Element)) return null;
  const cell = target.closest("td, th");
  const row = cell?.parentElement;
  const body = table.tBodies[0];
  if (
    !(cell instanceof HTMLTableCellElement) ||
    !(row instanceof HTMLTableRowElement) ||
    !body
  )
    return null;
  if (row.parentElement === body)
    return { r: row.sectionRowIndex, c: cell.cellIndex };
  if (row.parentElement === table.tFoot)
    return { r: body.rows.length, c: cell.cellIndex };
  return null;
}

/** Scrolls a cell clear of the pinned headers, staff names and totals, then
 * brings it into the window if the page itself needs to scroll. */
function reveal(table: HTMLTableElement, cell: HTMLTableCellElement) {
  const wrap = table.parentElement;
  if (!wrap) return;
  const view = wrap.getBoundingClientRect();
  const box = cell.getBoundingClientRect();
  const left = view.left + wrap.clientLeft;
  const top = view.top + wrap.clientTop;
  // The totals row stays pinned to the bottom.
  if (cell.parentElement?.parentElement !== table.tFoot) {
    const from = top + (table.tHead?.offsetHeight ?? 0);
    const to = top + wrap.clientHeight - (table.tFoot?.offsetHeight ?? 0);
    if (box.top < from) wrap.scrollTop -= from - box.top;
    else if (box.bottom > to) wrap.scrollTop += box.bottom - to;
  }
  // The staff column stays pinned to the left.
  if (cell.cellIndex > 0) {
    const from = left + (table.tHead?.rows[0]?.cells[0]?.offsetWidth ?? 0);
    const to = left + wrap.clientWidth;
    if (box.left < from) wrap.scrollLeft -= from - box.left;
    else if (box.right > to) wrap.scrollLeft += box.right - to;
  }
  cell.scrollIntoView({ block: "nearest", inline: "nearest" });
}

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
  const [spofOnly, setSpofOnly] = useState(false);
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
  // One read lists every employee's restrictions; the roster key refetches
  // when the active staff change.
  const restrictions = useAsyncQuery(employeeIdsKey, async () => {
    const map = new Map<string, PositionRestriction>();
    for (const r of readCommandResult(
      await listPositionRestrictions(null, "active"),
    )) {
      if (r.restriction_type === "cannot_work" && !r.archived_at) {
        map.set(`${r.employee_id}|${r.shift_position_id}`, r);
      }
    }
    return map;
  });

  useOtherScreenChanges(() => {
    positions.reload();
    restrictions.reload();
  });

  const activePositions = useMemo(() => positions.data ?? [], [positions.data]);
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

  const positionBenchCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pos of activePositions) {
      let eligible = 0;
      for (const emp of editableEmployees) {
        if (!restrictionMap.has(`${emp.id}|${pos.id}`)) eligible++;
      }
      counts.set(pos.id, eligible);
    }
    return counts;
  }, [activePositions, editableEmployees, restrictionMap]);

  const spofPositions = useMemo(
    () =>
      activePositions.filter(
        (pos) => (positionBenchCounts.get(pos.id) ?? 0) <= 1,
      ),
    [activePositions, positionBenchCounts],
  );
  const visiblePositions =
    spofOnly && spofPositions.length > 0 ? spofPositions : activePositions;
  const loading = positions.loading || restrictions.loading;
  const error = positions.error || restrictions.error;

  // The grid has one tab stop. It is kept by row and column key so it stays
  // on the same staff member and column across reloads; when that row or
  // column goes away, the last indices pick the cell that took its place.
  const rowKeys = [...editableEmployees.map((e) => `emp:${e.id}`), "totals"];
  const colKeys = [
    "staff",
    ...CAP_COLS.map((cap) => `cap:${cap.key}`),
    ...visiblePositions.map((pos) => `pos:${pos.id}`),
  ];
  const [cursor, setCursor] = useState({ row: "", col: "", r: 0, c: 0 });
  const indexOf = (keys: readonly string[], key: string, last: number) => {
    const at = keys.indexOf(key);
    return at >= 0 ? at : Math.min(last, keys.length - 1);
  };
  const stop: GridPosition = {
    r: indexOf(rowKeys, cursor.row, cursor.r),
    c: indexOf(colKeys, cursor.col, cursor.c),
  };
  const tabStop = (r: number, c: number) =>
    r === stop.r && c === stop.c ? 0 : -1;
  const totalsRow = editableEmployees.length;
  const tableRef = useRef<HTMLTableElement>(null);
  const focused = useRef<HTMLElement | null>(null);

  // A reload or filter can remove the focused cell. Focus the cell that took
  // its place instead of leaving focus on the page.
  useLayoutEffect(() => {
    const lost = focused.current;
    if (!lost || lost.isConnected) return;
    focused.current = null;
    const table = tableRef.current;
    const active = document.activeElement;
    if (!table || (active && active !== document.body)) return;
    const cell = gridCell(table, stop);
    if (cell) focusTarget(cell).focus();
  });

  function onGridFocus(e: FocusEvent<HTMLTableElement>) {
    const at = gridPosition(e.currentTarget, e.target);
    if (!at) return;
    const row = rowKeys[at.r];
    const col = colKeys[at.c];
    if (row === undefined || col === undefined) return;
    focused.current = e.target;
    setCursor((prev) =>
      prev.row === row && prev.col === col && prev.r === at.r && prev.c === at.c
        ? prev
        : { row, col, r: at.r, c: at.c },
    );
  }

  function onGridBlur(e: FocusEvent<HTMLTableElement>) {
    // Focus moved to another control on purpose; nothing to restore.
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
      focused.current = null;
  }

  // Data grid keys from the WAI-ARIA Authoring Practices. Space and Enter
  // reach the focused button, which toggles the cell or opens the profile.
  function onGridKeyDown(e: KeyboardEvent<HTMLTableElement>) {
    if (e.altKey || e.metaKey || e.shiftKey) return;
    const table = e.currentTarget;
    const at = gridPosition(table, e.target);
    if (!at) return;
    const lastRow = rowKeys.length - 1;
    const lastCol = colKeys.length - 1;
    let { r, c } = at;
    if (e.ctrlKey) {
      if (e.key !== "Home" && e.key !== "End") return;
      r = e.key === "Home" ? 0 : lastRow;
      c = e.key === "Home" ? 0 : lastCol;
    } else {
      switch (e.key) {
        case "ArrowRight":
          c = Math.min(c + 1, lastCol);
          break;
        case "ArrowLeft":
          c = Math.max(c - 1, 0);
          break;
        case "ArrowDown":
          r = Math.min(r + 1, lastRow);
          break;
        case "ArrowUp":
          r = Math.max(r - 1, 0);
          break;
        case "PageDown":
          r = Math.min(r + PAGE_ROWS, lastRow);
          break;
        case "PageUp":
          r = Math.max(r - PAGE_ROWS, 0);
          break;
        case "Home":
          c = 0;
          break;
        case "End":
          c = lastCol;
          break;
        default:
          return;
      }
    }
    e.preventDefault();
    const cell = gridCell(table, { r, c });
    if (!cell) return;
    focusTarget(cell).focus({ preventScroll: true });
    reveal(table, cell);
  }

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
        <div className="cluster" style={{ gap: 10 }}>
          <p className="field-help" style={{ margin: 0 }}>
            Click any cell to toggle capabilities or role eligibility. Bench
            depth counts appear in column headers.
          </p>
          {spofPositions.length > 0 && (
            <button
              type="button"
              className="pill"
              aria-pressed={spofOnly}
              onClick={() => setSpofOnly((v) => !v)}
            >
              <span aria-hidden="true">▲ </span>Thin bench ≤1 (
              {spofPositions.length})
            </button>
          )}
        </div>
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
            Add an employee, or clear the search and filters, to manage role
            eligibility here.
          </p>
        </div>
      ) : (
        <div
          className="role-matrix-wrap"
          role="region"
          aria-label="Department role and capability eligibility matrix"
        >
          <table
            ref={tableRef}
            className="role-matrix-table"
            role="grid"
            aria-label="Staff eligibility by capability and position"
            onFocus={onGridFocus}
            onBlur={onGridBlur}
            onKeyDown={onGridKeyDown}
          >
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
                {visiblePositions.length > 0 && (
                  <th
                    scope="colgroup"
                    colSpan={visiblePositions.length}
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
                {CAP_COLS.map((cap, idx) => {
                  const capCount = editableEmployees.filter(
                    (e) => e[cap.key],
                  ).length;
                  return (
                    <th
                      key={cap.key}
                      scope="col"
                      title={`${cap.label}: ${capCount} eligible`}
                      className={
                        idx === CAP_COLS.length - 1 ? "rm-group-end" : undefined
                      }
                    >
                      <div>{cap.short}</div>
                    </th>
                  );
                })}
                {visiblePositions.map((pos) => {
                  const bench = positionBenchCounts.get(pos.id) ?? 0;
                  const thin = bench <= 1;
                  return (
                    <th
                      key={pos.id}
                      scope="col"
                      title={`${pos.name}: ${bench} eligible staff${thin ? " (thin bench risk)" : ""}`}
                      className="rm-pos-col"
                    >
                      <div className="rm-pos-label">
                        {pos.display_label?.trim() || pos.name}
                      </div>
                      {thin && (
                        <small className="display tag tag-danger rm-thin-tag">
                          ▲ {bench}
                        </small>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {editableEmployees.map((emp, r) => {
                const empLabel = label(emp.id, emp.display_name);
                return (
                  <tr key={emp.id}>
                    <th scope="row" className="rm-staff-head">
                      <button
                        type="button"
                        className="rm-staff-link"
                        tabIndex={tabStop(r, 0)}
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
                            tabIndex={tabStop(r, 1 + idx)}
                            role="checkbox"
                            aria-checked={allowed}
                            aria-disabled={mutation.busy || reloading}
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
                    {visiblePositions.map((pos, idx) => {
                      const key = `${emp.id}|${pos.id}`;
                      const restricted = restrictionMap.has(key);
                      const isBusy = busyCell === key;
                      const posName = pos.display_label?.trim() || pos.name;
                      return (
                        <td key={pos.id}>
                          <button
                            type="button"
                            className={`rm-cell-btn${restricted ? " is-no" : " is-yes"}`}
                            tabIndex={tabStop(r, 1 + CAP_COLS.length + idx)}
                            role="checkbox"
                            aria-checked={!restricted}
                            aria-disabled={
                              mutation.busy || restrictions.loading
                            }
                            aria-label={`${empLabel} · ${posName}`}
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
                <th
                  scope="row"
                  className="rm-staff-head"
                  tabIndex={tabStop(totalsRow, 0)}
                >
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
                      tabIndex={tabStop(totalsRow, 1 + idx)}
                    >
                      {count <= 1 && <span aria-hidden="true">▲ </span>}
                      {count}
                      {count <= 1 && (
                        <span className="visually-hidden"> (low)</span>
                      )}
                    </td>
                  );
                })}
                {visiblePositions.map((pos, idx) => {
                  const count = positionBenchCounts.get(pos.id) ?? 0;
                  return (
                    <td
                      key={pos.id}
                      className={`rm-foot-count${count <= 1 ? " is-low" : ""}`}
                      tabIndex={tabStop(totalsRow, 1 + CAP_COLS.length + idx)}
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
