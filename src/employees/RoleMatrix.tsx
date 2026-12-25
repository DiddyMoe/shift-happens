import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import { positionRestrictions } from "../components/restrictionTargets";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import {
  employeeData,
  updateEmployee,
  type Employee,
  type EmployeeData,
} from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import {
  errorText,
  mutationFeedback,
  type Feedback,
} from "../lib/recordFeedback";
import { isActive } from "../lib/records";
import { plural } from "../lib/text";
import {
  listPositions,
  type Position,
  type PositionRestriction,
} from "../lib/positionsCoverage";
import { LoadingLine } from "../components/LoadingLine";
import { LoadError, RecordFeedback, SaveStatusPill } from "../RecordControls";
import { typeWords } from "./sentences";

type CapKey =
  | "can_work_day_shift"
  | "can_work_evening_shift"
  | "can_work_night_shift"
  | "can_work_weekends"
  | "can_work_holidays"
  | "can_work_ortho_or";

const CAP_COLS: readonly { key: CapKey; short: string; label: string }[] = [
  { key: "can_work_day_shift", short: "Day", label: "Day shifts" },
  { key: "can_work_evening_shift", short: "Evening", label: "Evening shifts" },
  { key: "can_work_night_shift", short: "Night", label: "Night shifts" },
  { key: "can_work_weekends", short: "Weekends", label: "Weekends" },
  { key: "can_work_holidays", short: "Holidays", label: "Holidays" },
  { key: "can_work_ortho_or", short: "ORTHO", label: "ORTHO & OR" },
];

/** Active and paused restrictions, by `employee id|position id`. */
type RestrictionRows = ReadonlyMap<string, readonly PositionRestriction[]>;

/** "Day shifts" in the middle of a sentence. */
const inSentence = (label: string) =>
  label.startsWith("ORTHO") ? label : label.toLowerCase();

const isRestricted = (rows: RestrictionRows, key: string) =>
  rows.get(key)?.some(isActive) ?? false;

/** Rows that PageUp and PageDown move through. */
const PAGE_ROWS = 10;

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

function reveal(table: HTMLTableElement, cell: HTMLTableCellElement) {
  const wrap = table.parentElement;
  if (!wrap) return;
  const view = wrap.getBoundingClientRect();
  const box = cell.getBoundingClientRect();
  const left = view.left + wrap.clientLeft;
  const top = view.top + wrap.clientTop;
  if (cell.parentElement?.parentElement !== table.tFoot) {
    const from = top + (table.tHead?.offsetHeight ?? 0);
    const to = top + wrap.clientHeight - (table.tFoot?.offsetHeight ?? 0);
    if (box.top < from) wrap.scrollTop -= from - box.top;
    else if (box.bottom > to) wrap.scrollTop += box.bottom - to;
  }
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
  allEmployees,
  label,
  onSelectEmployee,
  onEmployeesChanged,
  reloading,
}: {
  employees: readonly Employee[];
  allEmployees: readonly Employee[];
  label: (id: string, fallback: string) => string;
  onSelectEmployee: (employee: Employee) => void;
  onEmployeesChanged: () => void;
  reloading: boolean;
}) {
  const [pendingCells, setPendingCells] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pendingEmployees, setPendingEmployees] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [spofOnly, setSpofOnly] = useState(false);
  const [thinFirst, setThinFirst] = useState(false);
  const [posQuery, setPosQuery] = useState("");
  const [hoverCol, setHoverCol] = useState<number | null>(null);
  const [localPatch, setLocalPatch] = useState<{
    base: RestrictionRows | null;
    entries: RestrictionRows;
  }>({ base: null, entries: new Map() });
  const [localEmployees, setLocalEmployees] = useState<{
    base: readonly Employee[];
    byId: ReadonlyMap<string, Employee>;
  }>({ base: allEmployees, byId: new Map() });

  const latestEmployee = useCallback(
    (emp: Employee) =>
      localEmployees.base === allEmployees
        ? (localEmployees.byId.get(emp.id) ?? emp)
        : emp,
    [localEmployees, allEmployees],
  );

  const editableEmployees = useMemo(
    () => employees.filter(isActive).map(latestEmployee),
    [employees, latestEmployee],
  );
  const activeStaff = useMemo(
    () => allEmployees.filter(isActive).map(latestEmployee),
    [allEmployees, latestEmployee],
  );

  const positions = useCommandQuery("active-positions", () =>
    listPositions("active"),
  );
  const restrictions = useAsyncQuery(
    "role-matrix-restrictions",
    async (): Promise<RestrictionRows> => {
      const byCell = new Map<string, PositionRestriction[]>();
      for (const row of readCommandResult(
        await positionRestrictions.list(null, "current"),
      )) {
        const key = `${row.employee_id}|${row.shift_position_id}`;
        const rows = byCell.get(key);
        if (rows) rows.push(row);
        else byCell.set(key, [row]);
      }
      return byCell;
    },
  );

  useOtherScreenChanges(() => {
    positions.reload();
    restrictions.reload();
  });

  const ready = positions.data !== null && restrictions.data !== null;
  const activePositions = useMemo(
    () => (ready ? (positions.data ?? []) : []),
    [ready, positions.data],
  );
  const restrictionRows = useMemo((): RestrictionRows => {
    const base: RestrictionRows = restrictions.data ?? new Map();
    if (localPatch.base !== restrictions.data || localPatch.entries.size === 0)
      return base;
    return new Map([...base, ...localPatch.entries]);
  }, [restrictions.data, localPatch]);

  const capabilityCounts = useMemo(
    () =>
      new Map(
        CAP_COLS.map((cap) => [
          cap.key,
          activeStaff.filter((e) => e[cap.key]).length,
        ]),
      ),
    [activeStaff],
  );
  const positionBenchCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pos of activePositions) {
      let eligible = 0;
      for (const emp of activeStaff) {
        if (!isRestricted(restrictionRows, `${emp.id}|${pos.id}`)) eligible++;
      }
      counts.set(pos.id, eligible);
    }
    return counts;
  }, [activePositions, activeStaff, restrictionRows]);

  const spofPositions = useMemo(
    () =>
      activePositions.filter(
        (pos) => (positionBenchCounts.get(pos.id) ?? 0) <= 1,
      ),
    [activePositions, positionBenchCounts],
  );
  const visiblePositions = useMemo(() => {
    const needle = posQuery.trim().toLowerCase();
    let list =
      spofOnly && spofPositions.length > 0 ? spofPositions : activePositions;
    if (needle) {
      list = list.filter(
        (pos) =>
          pos.name.toLowerCase().includes(needle) ||
          (pos.display_label?.toLowerCase().includes(needle) ?? false),
      );
    }
    if (thinFirst) {
      list = [...list].sort(
        (a, b) =>
          (positionBenchCounts.get(a.id) ?? 0) -
            (positionBenchCounts.get(b.id) ?? 0) ||
          a.name.localeCompare(b.name),
      );
    }
    return list;
  }, [
    spofOnly,
    spofPositions,
    activePositions,
    posQuery,
    thinFirst,
    positionBenchCounts,
  ]);
  const error = positions.error || restrictions.error;
  const anySaving = pendingCells.size > 0;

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
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
      focused.current = null;
  }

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

  // Non-blocking capability toggle: only serializes edits on the same employee
  // row so rapid clicks across different rows never freeze the whole matrix.
  const toggleCapability = useCallback(
    async (emp: Employee, name: string, capKey: CapKey, capLabel: string) => {
      if (pendingEmployees.has(emp.id) || reloading) return;
      const cellKey = `${emp.id}|cap|${capKey}`;
      const nextVal = !emp[capKey];
      const data: EmployeeData = { ...employeeData(emp), [capKey]: nextVal };
      setPendingCells((prev) => new Set(prev).add(cellKey));
      setPendingEmployees((prev) => new Set(prev).add(emp.id));
      try {
        const result = await updateEmployee(emp, data);
        if (result.status === "success" || result.status === "no_change") {
          const saved = result.data;
          setLocalEmployees((prev) => ({
            base: allEmployees,
            byId: new Map([
              ...(prev.base === allEmployees ? prev.byId : []),
              [saved.id, saved],
            ]),
          }));
          setFeedback({
            message: `${name} ${nextVal ? "can now work" : "no longer works"} ${inSentence(capLabel)}.`,
            stale: false,
            failed: false,
          });
          onEmployeesChanged();
        } else {
          mutationFeedback(result, undefined, setFeedback, "");
        }
      } catch (err) {
        setFeedback({ message: errorText(err), stale: false, failed: true });
      } finally {
        setPendingCells((prev) => {
          const next = new Set(prev);
          next.delete(cellKey);
          return next;
        });
        setPendingEmployees((prev) => {
          const next = new Set(prev);
          next.delete(emp.id);
          return next;
        });
      }
    },
    [pendingEmployees, reloading, allEmployees, onEmployeesChanged],
  );

  // Non-blocking position toggle: each (employee, position) cell saves
  // independently without freezing other cells.
  const togglePosition = useCallback(
    async (
      emp: Employee,
      name: string,
      positionId: string,
      positionName: string,
    ) => {
      const key = `${emp.id}|${positionId}`;
      if (pendingCells.has(key) || restrictions.loading) return;
      const rows = restrictionRows.get(key) ?? [];
      const active = rows.find(isActive);
      const paused = rows.find((r) => !isActive(r));
      const save = () => {
        if (active)
          return active.notes
            ? positionRestrictions.update(active, {
                targetId: positionId,
                active_status: "inactive",
                notes: active.notes,
              })
            : positionRestrictions.archive(active);
        return paused
          ? positionRestrictions.update(paused, {
              targetId: positionId,
              active_status: "active",
              notes: paused.notes,
            })
          : positionRestrictions.create(emp.id, {
              targetId: positionId,
              active_status: "active",
              notes: null,
            });
      };
      setPendingCells((prev) => new Set(prev).add(key));
      try {
        const result = await save();
        if (result.status === "success" || result.status === "no_change") {
          const saved = result.data;
          const others = rows.filter((r) => r.id !== saved.id);
          setLocalPatch((prev) => ({
            base: restrictions.data,
            entries: new Map([
              ...(prev.base === restrictions.data ? prev.entries : []),
              [key, saved.archived_at ? others : [saved, ...others]],
            ]),
          }));
          setFeedback({
            message: active
              ? `${name} can now work ${positionName}${active.notes ? ". The note is kept" : ""}.`
              : `${name} no longer works ${positionName}.`,
            stale: false,
            failed: false,
          });
        } else {
          mutationFeedback(result, undefined, setFeedback, "");
        }
      } catch (err) {
        setFeedback({ message: errorText(err), stale: false, failed: true });
      } finally {
        setPendingCells((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [pendingCells, restrictions.loading, restrictions.data, restrictionRows],
  );

  return (
    <div className="role-matrix-section">
      <div className="role-matrix-bar">
        <div className="cluster" style={{ gap: 8 }}>
          {activePositions.length > 0 && (
            <input
              type="search"
              className="rm-pos-search"
              aria-label="Filter position columns"
              placeholder="Filter positions…"
              value={posQuery}
              onChange={(e) => setPosQuery(e.target.value)}
            />
          )}
          {activePositions.length > 1 && (
            <button
              type="button"
              className="pill"
              aria-pressed={thinFirst}
              onClick={() => setThinFirst((v) => !v)}
            >
              Thinnest bench first
            </button>
          )}
          {spofPositions.length > 0 && (
            <button
              type="button"
              className={`pill${spofOnly ? "" : " is-warn"}`}
              aria-pressed={spofOnly}
              onClick={() => setSpofOnly((v) => !v)}
            >
              SPOF risk: {spofPositions.length}{" "}
              {spofPositions.length === 1 ? "position" : "positions"} (≤1
              trained)
            </button>
          )}
        </div>
        <div className="role-matrix-legend">
          {anySaving ? (
            <span className="tag tag-muted" role="status" aria-live="polite">
              Saving {pendingCells.size}…
            </span>
          ) : (
            <SaveStatusPill dirty={false} feedback={feedback} />
          )}
          <span>
            <span className="rm-dot" aria-hidden="true">
              ✓
            </span>{" "}
            Works this
          </span>
          <span>
            <span className="rm-dot hatch-off" aria-hidden="true" /> Does not
            work this
          </span>
        </div>
      </div>

      <RecordFeedback
        errorsOnly
        feedback={feedback}
        busy={anySaving}
        onReload={() => {
          setFeedback(null);
          setLocalPatch({ base: null, entries: new Map() });
          setLocalEmployees({ base: allEmployees, byId: new Map() });
          positions.reload();
          restrictions.reload();
          onEmployeesChanged();
        }}
        reloadLabel="Read again"
      />

      {error && (
        <LoadError
          message={`Who can work which position could not be ${ready ? "refreshed" : "loaded"}. ${error}`}
          onRetry={() => {
            positions.reload();
            restrictions.reload();
          }}
        />
      )}

      {!ready && !error && <LoadingLine text="Loading who can work what…" />}

      {editableEmployees.length === 0 ? (
        <div className="empty">
          <h2>Nobody to show</h2>
          <p>
            Add a person, or clear the search and filters, to say who can work
            what.
          </p>
        </div>
      ) : (
        <div
          className="role-matrix-wrap"
          role="region"
          aria-label="Who can work what"
          onMouseLeave={() => setHoverCol(null)}
        >
          <table
            ref={tableRef}
            className="role-matrix-table"
            role="grid"
            aria-label="Shifts and positions each person can work"
            onFocus={onGridFocus}
            onBlur={onGridBlur}
            onKeyDown={onGridKeyDown}
          >
            <thead>
              <tr className="rm-group-row">
                <th scope="col" className="rm-staff-col rm-group-head">
                  <span className="visually-hidden">Name</span>
                </th>
                <th
                  scope="colgroup"
                  colSpan={CAP_COLS.length}
                  className="rm-group-head rm-group-end"
                >
                  Shifts and days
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
                  Name
                </th>
                {CAP_COLS.map((cap, idx) => {
                  const capCount = capabilityCounts.get(cap.key) ?? 0;
                  const colIdx = 1 + idx;
                  return (
                    <th
                      key={cap.key}
                      scope="col"
                      title={`${cap.label}: ${plural(capCount, "person", "people")}`}
                      className={[
                        idx === CAP_COLS.length - 1 ? "rm-group-end" : "",
                        hoverCol === colIdx ? "is-col-hover" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <div>{cap.short}</div>
                    </th>
                  );
                })}
                {visiblePositions.map((pos, idx) => {
                  const bench = positionBenchCounts.get(pos.id) ?? 0;
                  const thin = bench <= 1;
                  const colIdx = 1 + CAP_COLS.length + idx;
                  return (
                    <th
                      key={pos.id}
                      scope="col"
                      title={`${pos.name}: ${plural(bench, "person", "people")}`}
                      className={[
                        "rm-pos-col",
                        thin ? "is-spof-col" : "",
                        hoverCol === colIdx ? "is-col-hover" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <div className="rm-pos-label">
                        {pos.display_label?.trim() || pos.name}
                      </div>
                      {thin && (
                        <small className="rm-thin">
                          {bench === 0 ? "Nobody" : "1 trained"}
                        </small>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {editableEmployees.map((emp, r) => (
                <MatrixRow
                  key={emp.id}
                  employee={emp}
                  label={label(emp.id, emp.display_name)}
                  positions={visiblePositions}
                  restrictions={restrictionRows}
                  stopCol={r === stop.r ? stop.c : -1}
                  hoverCol={hoverCol}
                  pendingCells={pendingCells}
                  capabilitiesLocked={pendingEmployees.has(emp.id) || reloading}
                  positionsLocked={restrictions.loading}
                  onHoverCol={setHoverCol}
                  onSelect={onSelectEmployee}
                  onToggleCapability={(e, n, k, l) =>
                    void toggleCapability(e, n, k, l)
                  }
                  onTogglePosition={(e, n, pid, pn) =>
                    void togglePosition(e, n, pid, pn)
                  }
                />
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th
                  scope="row"
                  className="rm-staff-head"
                  tabIndex={tabStop(totalsRow, 0)}
                >
                  Bench count
                </th>
                {CAP_COLS.map((cap, idx) => {
                  const count = capabilityCounts.get(cap.key) ?? 0;
                  const colIdx = 1 + idx;
                  return (
                    <td
                      key={cap.key}
                      className={[
                        "rm-foot-count",
                        idx === CAP_COLS.length - 1 ? "rm-group-end" : "",
                        count <= 1 ? "is-low" : "",
                        hoverCol === colIdx ? "is-col-hover" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      tabIndex={tabStop(totalsRow, colIdx)}
                    >
                      {count <= 1 && <span aria-hidden="true">! </span>}
                      {count}
                      {count <= 1 && (
                        <span className="visually-hidden"> (low)</span>
                      )}
                    </td>
                  );
                })}
                {visiblePositions.map((pos, idx) => {
                  const count = positionBenchCounts.get(pos.id) ?? 0;
                  const colIdx = 1 + CAP_COLS.length + idx;
                  return (
                    <td
                      key={pos.id}
                      className={[
                        "rm-foot-count",
                        count <= 1 ? "is-low" : "",
                        hoverCol === colIdx ? "is-col-hover" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      tabIndex={tabStop(totalsRow, colIdx)}
                    >
                      {count <= 1 && <span aria-hidden="true">! </span>}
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

const MatrixRow = memo(function MatrixRow({
  employee: emp,
  label,
  positions,
  restrictions,
  stopCol,
  hoverCol,
  pendingCells,
  capabilitiesLocked,
  positionsLocked,
  onHoverCol,
  onSelect,
  onToggleCapability,
  onTogglePosition,
}: {
  employee: Employee;
  label: string;
  positions: readonly Position[];
  restrictions: RestrictionRows;
  stopCol: number;
  hoverCol: number | null;
  pendingCells: ReadonlySet<string>;
  capabilitiesLocked: boolean;
  positionsLocked: boolean;
  onHoverCol: (col: number | null) => void;
  onSelect: (employee: Employee) => void;
  onToggleCapability: (
    employee: Employee,
    name: string,
    capKey: CapKey,
    capLabel: string,
  ) => void;
  onTogglePosition: (
    employee: Employee,
    name: string,
    positionId: string,
    positionName: string,
  ) => void;
}) {
  const tabStop = (c: number) => (c === stopCol ? 0 : -1);
  return (
    <tr>
      <th
        scope="row"
        className="rm-staff-head"
        onMouseEnter={() => onHoverCol(null)}
      >
        <button
          type="button"
          className="rm-staff-link"
          tabIndex={tabStop(0)}
          onClick={() => onSelect(emp)}
        >
          <span className="rm-staff-name">{label}</span>
          <span className="rm-staff-type">
            {typeWords[emp.employment_type]}
          </span>
        </button>
      </th>
      {CAP_COLS.map((cap, idx) => {
        const allowed = emp[cap.key];
        const cellKey = `${emp.id}|cap|${cap.key}`;
        const isBusy = pendingCells.has(cellKey);
        const colIdx = 1 + idx;
        return (
          <td
            key={cap.key}
            className={[
              idx === CAP_COLS.length - 1 ? "rm-group-end" : "",
              hoverCol === colIdx ? "is-col-hover" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            onMouseEnter={() => onHoverCol(colIdx)}
          >
            <button
              type="button"
              className={`rm-cell-btn${allowed ? "" : " hatch-off"}`}
              tabIndex={tabStop(colIdx)}
              role="checkbox"
              aria-checked={allowed}
              aria-disabled={capabilitiesLocked || isBusy}
              aria-label={`${label} · ${cap.label}`}
              title={`${label} ${allowed ? "works" : "does not work"} ${inSentence(cap.label)}`}
              onClick={() => onToggleCapability(emp, label, cap.key, cap.label)}
            >
              {isBusy ? "…" : allowed ? "✓" : ""}
            </button>
          </td>
        );
      })}
      {positions.map((pos, idx) => {
        const key = `${emp.id}|${pos.id}`;
        const restriction = restrictions.get(key)?.find(isActive);
        const restricted = restriction !== undefined;
        const isBusy = pendingCells.has(key);
        const posName = pos.display_label?.trim() || pos.name;
        const colIdx = 1 + CAP_COLS.length + idx;
        return (
          <td
            key={pos.id}
            className={hoverCol === colIdx ? "is-col-hover" : undefined}
            onMouseEnter={() => onHoverCol(colIdx)}
          >
            <button
              type="button"
              className={`rm-cell-btn${restricted ? " hatch-off" : ""}`}
              tabIndex={tabStop(colIdx)}
              role="checkbox"
              aria-checked={!restricted}
              aria-disabled={positionsLocked || isBusy}
              aria-label={`${label} · ${posName}`}
              title={
                restricted
                  ? `${label} does not work ${posName}${restriction.notes ? `: ${restriction.notes}` : ""}`
                  : `${label} works ${posName}`
              }
              onClick={() => onTogglePosition(emp, label, pos.id, posName)}
            >
              {isBusy ? "…" : restricted ? "" : "✓"}
            </button>
          </td>
        );
      })}
    </tr>
  );
});
