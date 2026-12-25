import {
  type ActiveStatus,
  type RecordFilter,
  isActive,
  matchesFilter,
  statusSuffix,
} from "../lib/records";
import { capitalize, textSearchKey } from "../lib/text";
import { StatusAndNotesFields } from "./RecordFields";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { staffLabels } from "../lib/staffLabels";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { Link, useSearchParams } from "react-router";
import {
  Confirmation,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
} from "../RecordControls";
import { RecordStatusTag } from "./RecordStatusTag";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { listEmployees, type Employee } from "../lib/employees";
import { readCommandResult, type CommandResult } from "../lib/ipc";
import { useAnnouncement } from "../lib/announce";
import { useRevealOnMount } from "../lib/reveal";

/** A record an employee can be kept off, such as a shift. */
export interface RestrictionTargetRecord {
  readonly id: string;
  readonly name: string;
  readonly active_status: ActiveStatus;
  readonly archived_at: string | null;
}
export interface RestrictionRecord {
  readonly id: string;
  readonly employee_id: string;
  readonly active_status: ActiveStatus;
  readonly archived_at: string | null;
  readonly notes: string | null;
}
/** The editable part of a cannot-work restriction. */
export interface RestrictionValues {
  readonly targetId: string;
  readonly active_status: ActiveStatus;
  readonly notes: string | null;
}
/** What a restrictions panel manages and the commands it uses. Define it at
 * module level so its functions keep one identity. */
export interface RestrictionTarget<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
> {
  /** What the employee is kept off, in lower case: "shift". */
  readonly noun: string;
  /** The section's id, so other screens can link to it. */
  readonly sectionId: string;
  readonly listTargets: () => Promise<CommandResult<readonly T[]>>;
  /** Null lists every employee's restrictions. */
  readonly list: (
    employeeId: string | null,
    filter: RecordFilter,
  ) => Promise<CommandResult<readonly R[]>>;
  readonly create: (
    employeeId: string,
    values: RestrictionValues,
  ) => Promise<CommandResult<R>>;
  readonly update: (
    row: R,
    values: RestrictionValues,
  ) => Promise<CommandResult<R>>;
  readonly archive: (row: R) => Promise<CommandResult<R>>;
  readonly targetOf: (row: R) => string;
}

type Mutation = ReturnType<typeof useRecordMutation>;
type RestrictionList<R> = ReturnType<typeof useCommandQuery<readonly R[]>>;

/**
 * Cannot-work restrictions for a target category (shifts or positions).
 * Offers both a quick-toggle Staff × Target matrix and a focused single-employee
 * detail view (synced with `?employee=` when linked from other screens).
 */
export function RestrictionsPanel<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>({
  target,
  edits,
  sourceRefresh,
}: {
  target: RestrictionTarget<T, R>;
  edits: DraftSwitch;
  /** Changes when the targets were edited on this screen, to reload them. */
  sourceRefresh: number;
}) {
  const [params, setParams] = useSearchParams();
  const linkedId = params.get("employee") ?? "";
  const [mode, setMode] = useState<"matrix" | "employee">(
    linkedId ? "employee" : "matrix",
  );
  // A discarded form counts as unsaved until it has left the screen. Changing
  // the URL before that makes the page ask about the same edits again, so a
  // choice shows here first and goes into the URL after.
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [seenLinkedId, setSeenLinkedId] = useState(linkedId);
  const mutation = useRecordMutation();
  if (linkedId !== seenLinkedId) {
    setSeenLinkedId(linkedId);
    setChosenId(null);
    // The last message was about the person shown before.
    mutation.setFeedback(null);
    if (linkedId) setMode("employee");
    // Back leads from a person to the table. Choosing nobody in the picker
    // sets chosenId to "" first, and stays on "One person".
    else if (chosenId === null) setMode("matrix");
  }
  const employeeId = chosenId ?? linkedId;
  const linkTo = useEffectEvent((id: string) => {
    if (id !== linkedId) setParams(id ? { employee: id } : {});
  });
  useEffect(() => {
    if (chosenId !== null && !edits.dirty) linkTo(chosenId);
  }, [chosenId, edits.dirty]);

  const employees = useCommandQuery("employees", () =>
    listEmployees("all", null, "", { omit_notes: true }),
  );
  const targets = useCommandQuery(`targets#${sourceRefresh}`, () =>
    target.listTargets(),
  );
  function reload() {
    employees.reload();
    targets.reload();
  }
  useOtherScreenChanges(reload);
  const error = employees.error || targets.error;
  const staff = useMemo(
    () => staffLabels(employees.data ?? []).employees(),
    [employees.data],
  );
  const activeStaff = useMemo(() => staff.filter(isActive), [staff]);
  const activeTargets = useMemo(
    () => (targets.data ?? []).filter(isActive),
    [targets.data],
  );
  const employee = staff.find((e) => e.id === employeeId);
  const titleId = `${target.sectionId}-title`;
  const loaded = !!employees.data && !!targets.data;
  useAnnouncement(
    !loaded && !error ? `Loading people and ${target.noun}s…` : null,
  );
  useAnnouncement(
    loaded &&
      !!employees.data?.length &&
      mode === "employee" &&
      employeeId &&
      !employee
      ? "That person wasn’t found. Choose another person."
      : null,
    "assertive",
  );

  // Opening an employee takes the matrix away, so focus moves to the picker.
  const employeeSelect = useRef<HTMLSelectElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const openEmployee = useCallback(
    (id: string) => {
      setChosenId(id);
      setMode("employee");
      focusAfterRender(() => employeeSelect.current);
    },
    [focusAfterRender],
  );
  // Going Back to the matrix takes the picker away. The cleanup of a layout
  // effect asks in time for the focus move of the same render.
  const everyoneButton = useRef<HTMLButtonElement>(null);
  const leaveEmployee = useCallback(
    () => focusAfterRender(() => everyoneButton.current, true),
    [focusAfterRender],
  );
  useLayoutEffect(() => {
    if (mode === "employee") return leaveEmployee;
  }, [mode, leaveEmployee]);

  function switchMode(next: "matrix" | "employee") {
    if (mode === next) return;
    edits.change(() => {
      mutation.setFeedback(null);
      setMode(next);
      if (next === "matrix") setChosenId("");
    });
  }

  return (
    <section
      id={target.sectionId}
      tabIndex={-1}
      className="section"
      aria-labelledby={titleId}
    >
      <header className="section-header">
        <div>
          <h2 id={titleId}>Who can work each {target.noun}</h2>
          <p className="section-lede">
            Press a cell to block a {target.noun} for a person or to open it
            again. Choose one person to add notes and see older entries.
          </p>
        </div>
        <div className="segmented" role="group" aria-label="Who to show">
          <button
            ref={everyoneButton}
            type="button"
            aria-pressed={mode === "matrix"}
            onClick={() => switchMode("matrix")}
          >
            Everyone
          </button>
          <button
            type="button"
            aria-pressed={mode === "employee"}
            onClick={() => switchMode("employee")}
          >
            One person
          </button>
        </div>
      </header>

      {error && <LoadError message={error} onRetry={reload} />}
      {!employees.data || !targets.data ? (
        !error && (
          <p className="status-line">Loading people and {target.noun}s…</p>
        )
      ) : employees.data.length === 0 ? (
        <div className="empty">
          <p>
            Nobody is on the staff list yet. Add them on the{" "}
            <Link to="/employees">People</Link> page first.
          </p>
        </div>
      ) : mode === "matrix" ? (
        <RestrictionsMatrix
          target={target}
          employees={activeStaff}
          targets={activeTargets}
          onOpenEmployee={openEmployee}
        />
      ) : (
        <>
          <div className="toolbar">
            <label className="toolbar-grow">
              Person
              <select
                ref={employeeSelect}
                value={employeeId}
                disabled={!employees.data || mutation.busy}
                onChange={(e) => {
                  const nextId = e.target.value;
                  edits.change(() => {
                    mutation.setFeedback(null);
                    setChosenId(nextId);
                  });
                }}
              >
                <option value="">Choose a person</option>
                {employeeId && employees.data && !employee && (
                  <option value={employeeId}>Person not found</option>
                )}
                {staff.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.display_name}
                    {statusSuffix(e)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {employeeId && !employee ? (
            <div className="notice notice-error">
              <p>That person wasn&rsquo;t found. Choose another person.</p>
            </div>
          ) : !employee ? (
            <div className="empty">
              <p>
                Choose a person to see which {target.noun}s they never work.
              </p>
            </div>
          ) : (
            <RestrictionManager
              key={employee.id}
              target={target}
              employee={employee}
              targets={targets.data}
              sourcesReady={!!employees.currentData && !!targets.currentData}
              edits={edits}
              mutation={mutation}
            />
          )}
        </>
      )}
    </section>
  );
}

/** Shared by every employee without restrictions, so memo(MatrixRow) can skip
 * their rows. */
const NO_ROWS: readonly never[] = [];

function RestrictionsMatrix<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>({
  target,
  employees,
  targets,
  onOpenEmployee,
}: {
  target: RestrictionTarget<T, R>;
  employees: readonly Employee[];
  targets: readonly T[];
  onOpenEmployee: (employeeId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [targetSearch, setTargetSearch] = useState("");
  const [hoverCol, setHoverCol] = useState<number | null>(null);
  const [pendingCells, setPendingCells] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pendingEmployees, setPendingEmployees] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [statusNote, setStatusNote] = useState("");
  // An object, so the same error after another failed click is read again.
  const [actionError, setActionError] = useState<{ message: string } | null>(
    null,
  );
  useAnnouncement(actionError?.message, "assertive", actionError);

  // One read for every employee. Rows of employees not shown are ignored, so
  // an employee list reload needs no matrix reload of its own.
  const matrixQuery = useAsyncQuery(
    `${target.sectionId}:matrix`,
    async (): Promise<ReadonlyMap<string, readonly R[]>> => {
      const byEmployee = new Map<string, R[]>();
      for (const row of readCommandResult(await target.list(null, "current"))) {
        const rows = byEmployee.get(row.employee_id);
        if (rows) rows.push(row);
        else byEmployee.set(row.employee_id, [row]);
      }
      return byEmployee;
    },
  );
  useOtherScreenChanges(matrixQuery.reload);
  useAnnouncement(
    targets.length > 0 &&
      employees.length > 0 &&
      !matrixQuery.data &&
      !matrixQuery.error
      ? "Loading who works what…"
      : null,
  );

  const [overrides, setOverrides] = useState<Map<string, readonly R[]>>(
    () => new Map(),
  );
  const [seenData, setSeenData] = useState(matrixQuery.data);
  if (matrixQuery.data !== seenData) {
    setSeenData(matrixQuery.data);
    setOverrides(new Map());
  }

  const rowsByEmployee = useMemo(
    () => new Map([...(matrixQuery.data ?? []), ...overrides]),
    [matrixQuery.data, overrides],
  );
  const rowsFor = (empId: string) => rowsByEmployee.get(empId) ?? NO_ROWS;
  const blockedByTarget = useMemo(() => {
    const counts = new Map<string, number>();
    for (const emp of employees)
      for (const row of rowsByEmployee.get(emp.id) ?? NO_ROWS)
        if (isActive(row)) {
          const id = target.targetOf(row);
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
    return counts;
  }, [employees, rowsByEmployee, target]);

  // Typing stays quick in a long staff list; the rows catch up after it.
  const needle = textSearchKey(useDeferredValue(search));
  const filteredEmployees = useMemo(
    () =>
      needle
        ? employees.filter((e) =>
            textSearchKey(e.display_name).includes(needle),
          )
        : employees,
    [employees, needle],
  );

  const targetNeedle = textSearchKey(useDeferredValue(targetSearch));
  const visibleTargets = useMemo(
    () =>
      targetNeedle
        ? targets.filter((t) => textSearchKey(t.name).includes(targetNeedle))
        : targets,
    [targets, targetNeedle],
  );

  function onMatrixKeyDown(e: KeyboardEvent<HTMLTableElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const cell =
      e.target instanceof Element ? e.target.closest("td, th") : null;
    const row = cell?.parentElement;
    const body = e.currentTarget.tBodies[0];
    if (
      !(cell instanceof HTMLTableCellElement) ||
      !(row instanceof HTMLTableRowElement) ||
      !body ||
      row.parentElement !== body
    )
      return;
    let r = row.sectionRowIndex;
    let c = cell.cellIndex;
    const maxR = body.rows.length - 1;
    const maxC = row.cells.length - 1;
    switch (e.key) {
      case "ArrowRight":
        c = Math.min(c + 1, maxC);
        break;
      case "ArrowLeft":
        c = Math.max(c - 1, 0);
        break;
      case "ArrowDown":
        r = Math.min(r + 1, maxR);
        break;
      case "ArrowUp":
        r = Math.max(r - 1, 0);
        break;
      case "Home":
        c = 0;
        break;
      case "End":
        c = maxC;
        break;
      default:
        return;
    }
    e.preventDefault();
    const nextCell = body.rows[r]?.cells[c];
    const focusable =
      nextCell?.querySelector<HTMLElement>("button") ?? nextCell;
    focusable?.focus();
    focusable?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  async function toggleCell(emp: Employee, t: T) {
    if (pendingEmployees.has(emp.id)) return;
    const cellKey = `${emp.id}|${t.id}`;
    setPendingCells((prev) => new Set(prev).add(cellKey));
    setPendingEmployees((prev) => new Set(prev).add(emp.id));
    setActionError(null);
    const current = rowsFor(emp.id);
    const activeRow = current.find(
      (r) => target.targetOf(r) === t.id && isActive(r),
    );
    const inactiveRow = current.find(
      (r) => target.targetOf(r) === t.id && !isActive(r) && !r.archived_at,
    );
    try {
      let nextRows: readonly R[];
      if (activeRow) {
        if (activeRow.notes) {
          const updated = readCommandResult(
            await target.update(activeRow, {
              targetId: t.id,
              active_status: "inactive",
              notes: activeRow.notes,
            }),
          );
          nextRows = current.map((r) => (r.id === activeRow.id ? updated : r));
        } else {
          readCommandResult(await target.archive(activeRow));
          nextRows = current.filter((r) => r.id !== activeRow.id);
        }
        setStatusNote(
          activeRow.notes
            ? `${emp.display_name} can work ${t.name} again. The note is kept.`
            : `${emp.display_name} can work ${t.name} again.`,
        );
      } else if (inactiveRow) {
        const updated = readCommandResult(
          await target.update(inactiveRow, {
            targetId: t.id,
            active_status: "active",
            notes: inactiveRow.notes,
          }),
        );
        nextRows = current.map((r) => (r.id === inactiveRow.id ? updated : r));
        setStatusNote(`${emp.display_name} no longer works ${t.name}.`);
      } else {
        const created = readCommandResult(
          await target.create(emp.id, {
            targetId: t.id,
            active_status: "active",
            notes: null,
          }),
        );
        nextRows = [...current, created];
        setStatusNote(`${emp.display_name} no longer works ${t.name}.`);
      }
      setOverrides((prev) => new Map(prev).set(emp.id, nextRows));
    } catch (err) {
      setActionError({
        message:
          err instanceof Error ? err.message : "Couldn’t save the change.",
      });
      // Else the result of an earlier press stays beside the error.
      setStatusNote("");
      matrixQuery.reload();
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
  }
  // A stable handler lets memo(MatrixRow) skip the rows a save doesn't change.
  const latestToggle = useRef(toggleCell);
  useEffect(() => {
    latestToggle.current = toggleCell;
  });
  const onToggle = useCallback(
    (emp: Employee, t: T) => void latestToggle.current(emp, t),
    [],
  );

  if (targets.length === 0) {
    return (
      <div className="empty">
        <p>No {target.noun} is in use yet. Add one or make one active first.</p>
      </div>
    );
  }
  if (employees.length === 0) {
    return (
      <div className="empty">
        <p>Nobody on the staff list is active.</p>
      </div>
    );
  }
  if (matrixQuery.error) {
    return (
      <LoadError message={matrixQuery.error} onRetry={matrixQuery.reload} />
    );
  }
  if (!matrixQuery.data) {
    return <p className="status-line">Loading who works what…</p>;
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <label className="toolbar-grow">
          Find a person
          <input
            type="search"
            placeholder="Name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {targets.length >= 6 && (
          <label>
            Filter {target.noun}s
            <input
              type="search"
              placeholder={`${capitalize(target.noun)} name`}
              value={targetSearch}
              onChange={(e) => setTargetSearch(e.target.value)}
            />
          </label>
        )}
        <div className="toolbar-end">
          <span className="fine-print" role="status" aria-live="polite">
            {pendingCells.size > 0
              ? `Saving ${pendingCells.size}…`
              : statusNote || "Each press saves right away."}
          </span>
        </div>
      </div>
      {actionError && (
        <div className="notice notice-error">
          <p>{actionError.message}</p>
        </div>
      )}
      <div
        className="table-wrap restriction-matrix-wrap"
        tabIndex={0}
        role="region"
        aria-label={`Who can work each ${target.noun}`}
        onMouseLeave={() => setHoverCol(null)}
      >
        <table
          className="data-table restriction-matrix"
          role="grid"
          onKeyDown={onMatrixKeyDown}
        >
          <thead>
            <tr>
              <th scope="col" className="rm-staff-col">
                Person
              </th>
              {visibleTargets.map((t, idx) => {
                const blocked = blockedByTarget.get(t.id) ?? 0;
                const available = Math.max(0, employees.length - blocked);
                return (
                  <th
                    key={t.id}
                    scope="col"
                    className={`rm-target-col${hoverCol === idx ? " is-col-hover" : ""}`}
                  >
                    {t.name}
                    <span
                      className={`rm-col-count${blocked > 0 ? " is-blocked" : ""}`}
                    >
                      {available}/{employees.length} can work
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {filteredEmployees.map((emp) => (
              <MatrixRow
                key={emp.id}
                target={target}
                employee={emp}
                rows={rowsFor(emp.id)}
                targets={visibleTargets}
                hoverCol={hoverCol}
                rowBusy={pendingEmployees.has(emp.id)}
                pendingCells={pendingCells}
                onHoverCol={setHoverCol}
                onToggle={onToggle}
                onOpenEmployee={onOpenEmployee}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MatrixRowView<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>({
  target,
  employee,
  rows,
  targets,
  hoverCol,
  rowBusy,
  pendingCells,
  onHoverCol,
  onToggle,
  onOpenEmployee,
}: {
  target: RestrictionTarget<T, R>;
  employee: Employee;
  rows: readonly R[];
  targets: readonly T[];
  hoverCol: number | null;
  rowBusy: boolean;
  pendingCells: ReadonlySet<string>;
  onHoverCol: (col: number | null) => void;
  onToggle: (employee: Employee, target: T) => void;
  onOpenEmployee: (employeeId: string) => void;
}) {
  // A shift or position no longer in use keeps its restrictions but has no
  // column here.
  const blockedCount = targets.filter((t) =>
    rows.some((r) => target.targetOf(r) === t.id && isActive(r)),
  ).length;
  return (
    <tr>
      <th scope="row" className="rm-staff-cell">
        <div className="rm-staff">
          <button
            type="button"
            className="btn-link rm-staff-btn"
            onClick={() => onOpenEmployee(employee.id)}
            title="Show notes and older entries for this person"
          >
            {employee.display_name}
          </button>
          {blockedCount > 0 && (
            <span className="tag">{blockedCount} blocked</span>
          )}
        </div>
      </th>
      {targets.map((t, idx) => {
        const activeRow = rows.find(
          (r) => target.targetOf(r) === t.id && isActive(r),
        );
        const isBlocked = Boolean(activeRow);
        const cellBusy = pendingCells.has(`${employee.id}|${t.id}`);
        return (
          <td
            key={t.id}
            className={`rm-cell${hoverCol === idx ? " is-col-hover" : ""}`}
            onMouseEnter={() => onHoverCol(idx)}
          >
            {/* The text names the state, so no aria-pressed. */}
            <button
              type="button"
              className={`rm-toggle${isBlocked ? " is-blocked hatch-off" : " is-allowed"}`}
              aria-disabled={rowBusy}
              title={
                isBlocked
                  ? `${employee.display_name} never works ${t.name}.${activeRow?.notes ? ` Note: ${activeRow.notes}` : ""}`
                  : `${employee.display_name} can work ${t.name}.`
              }
              onClick={() => onToggle(employee, t)}
            >
              {cellBusy ? "…" : isBlocked ? "✕" : "✓"}
              <span className="visually-hidden">
                {isBlocked ? "Blocked" : "Allowed"}: {employee.display_name} on{" "}
                {t.name}
              </span>
            </button>
          </td>
        );
      })}
    </tr>
  );
}
/** memo() loses the type parameters, so the cast keeps them. */
const MatrixRow = memo(MatrixRowView) as typeof MatrixRowView;

/**
 * Employee-scoped restriction manager for embedding directly inside the
 * person's sheet without repeating the person picker.
 */
export function EmployeeRestrictionSection<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>({
  target,
  employee,
  edits,
  currentRows,
}: {
  target: RestrictionTarget<T, R>;
  employee: Employee;
  edits: DraftSwitch;
  currentRows: RestrictionList<R>;
}) {
  const targets = useCommandQuery(`emp-targets:${target.sectionId}`, () =>
    target.listTargets(),
  );
  useOtherScreenChanges(targets.reload);
  const mutation = useRecordMutation();
  useAnnouncement(
    !targets.data && !targets.error ? `Loading ${target.noun}s…` : null,
  );
  return (
    <>
      {targets.error && (
        <LoadError message={targets.error} onRetry={targets.reload} />
      )}
      {targets.data ? (
        <RestrictionManager
          key={`${target.sectionId}:${employee.id}`}
          target={target}
          employee={employee}
          targets={targets.data}
          sourcesReady={!!targets.currentData}
          mutation={mutation}
          edits={edits}
          currentRows={currentRows}
          embedded
        />
      ) : (
        !targets.error && <p className="status-line">Loading {target.noun}s…</p>
      )}
    </>
  );
}

function RestrictionManager<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>({
  target,
  employee,
  targets,
  mutation,
  edits,
  currentRows,
  sourcesReady,
  embedded = false,
}: {
  target: RestrictionTarget<T, R>;
  employee: Employee;
  targets: readonly T[];
  mutation: Mutation;
  edits: DraftSwitch;
  currentRows?: RestrictionList<R>;
  sourcesReady: boolean;
  embedded?: boolean;
}) {
  const { busy, feedback, setFeedback, run } = mutation;
  const [filter, setFilter] = useState<RecordFilter>("current");
  const scope = filter === "archived" || filter === "all" ? "all" : "current";
  const shared = scope === "current" ? currentRows : undefined;
  const local = useCommandQuery(
    shared ? null : JSON.stringify([employee.id, scope]),
    () => target.list(employee.id, scope),
  );
  useOtherScreenChanges(local.reload);
  const rows = shared ?? local;
  const ready = sourcesReady && !!rows.currentData;
  useAnnouncement(
    !rows.error && (rows.data === null || rows.stale)
      ? "Loading restrictions…"
      : null,
  );
  const visible = useMemo(
    () => rows.data?.filter((r) => matchesFilter(r, filter)) ?? [],
    [rows.data, filter],
  );
  const [draft, setDraft] = useState<{
    row: R | null;
    values: RestrictionValues;
  } | null>(null);
  const [opened, setOpened] = useState(0);
  const [archive, setArchive] = useState<R | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = () => focusAfterRender(() => heading.current);
  const employeeActive = isActive(employee);
  const activeTargets = targets.filter(isActive);

  const activeByTarget = useMemo(() => {
    const map = new Map<string, R>();
    for (const row of rows.data ?? [])
      if (isActive(row)) map.set(target.targetOf(row), row);
    return map;
  }, [rows.data, target]);

  const inactiveByTarget = useMemo(() => {
    const map = new Map<string, R>();
    for (const row of rows.data ?? [])
      if (!isActive(row) && !row.archived_at)
        map.set(target.targetOf(row), row);
    return map;
  }, [rows.data, target]);

  const restricted = useMemo(() => {
    const ids = new Map<string, string>();
    for (const [tId, row] of activeByTarget) ids.set(tId, row.id);
    return ids;
  }, [activeByTarget]);

  const blockedCount = activeTargets.filter((t) =>
    activeByTarget.has(t.id),
  ).length;
  const byId = new Map(targets.map((t) => [t.id, t]));
  const findTarget = (id: string) => byId.get(id);
  const targetName = (id: string) =>
    findTarget(id)?.name ?? `Unavailable ${target.noun}`;
  function inEffectStatus(row: R) {
    const linked = findTarget(target.targetOf(row));
    // The status tag beside it already says inactive or archived.
    if (!isActive(row)) return null;
    if (!employeeActive) return "Paused: this person is not active";
    if (!linked || !isActive(linked))
      return `Paused: this ${target.noun} is not in use`;
    return "Blocked";
  }
  function open(row: R | null, values: RestrictionValues) {
    edits.change(() => {
      setDraft({ row, values });
      setOpened((v) => v + 1);
      setFeedback(null);
    });
  }
  function changed() {
    setDraft(null);
    rows.reload();
    if (!shared) currentRows?.reload();
  }
  async function quickToggleTarget(t: T) {
    if (busy || !ready || !employeeActive) return;
    const activeRow = activeByTarget.get(t.id);
    const inactiveRow = inactiveByTarget.get(t.id);
    if (activeRow) {
      if (activeRow.notes) {
        await run(
          () =>
            target.update(activeRow, {
              targetId: t.id,
              active_status: "inactive",
              notes: activeRow.notes,
            }),
          {
            success: `${t.name} is open again. The note is kept.`,
            onSuccess: changed,
          },
        );
      } else {
        await run(() => target.archive(activeRow), {
          success: `${t.name} is open again.`,
          onSuccess: changed,
        });
      }
    } else if (inactiveRow) {
      await run(
        () =>
          target.update(inactiveRow, {
            targetId: t.id,
            active_status: "active",
            notes: inactiveRow.notes,
          }),
        { success: `${t.name} is blocked now.`, onSuccess: changed },
      );
    } else {
      await run(
        () =>
          target.create(employee.id, {
            targetId: t.id,
            active_status: "active",
            notes: null,
          }),
        { success: `${t.name} is blocked now.`, onSuccess: changed },
      );
    }
  }
  async function save(values: RestrictionValues) {
    const row = draft?.row ?? null;
    await run(
      () =>
        row ? target.update(row, values) : target.create(employee.id, values),
      {
        success: "Restriction saved.",
        onSuccess: () => {
          changed();
          focusHeading();
        },
        // Saving disables the form, which drops focus from it. The error above
        // has just scrolled into view, so focus returns without scrolling away.
        onFailure: () =>
          focusAfterRender(() => {
            form.current
              ?.querySelector<HTMLElement>('[type="submit"]')
              ?.focus({ preventScroll: true });
            return null;
          }, true),
      },
    );
  }
  async function confirmArchive() {
    if (!archive) return;
    const row = archive;
    const result = await run(() => target.archive(row), {
      success: "Restriction archived.",
      onSuccess: changed,
    });
    setArchive(null);
    if (result?.status === "success" || result?.status === "no_change")
      focusHeading();
  }
  const Noun = capitalize(target.noun);
  return (
    <div className={embedded ? "restrictions is-embedded" : "restrictions"}>
      <h3
        ref={heading}
        tabIndex={-1}
        className={currentRows ? "visually-hidden" : "restrictions-title"}
      >
        Restrictions for {employee.display_name}
      </h3>
      {!employeeActive && (
        <div className="notice notice-warn">
          <p>
            This person is inactive or archived. You can turn a restriction off
            or archive it. To add one, change its {target.noun}, or turn it on
            again, make the person active first.
          </p>
        </div>
      )}

      {/* Instant click-to-toggle board for active targets */}
      {employeeActive &&
        activeTargets.length > 0 &&
        rows.data &&
        !rows.error && (
          <div className="restriction-quick-board">
            <div className="restriction-quick-head">
              <span className="field-label">
                {blockedCount === 0
                  ? "Nothing is blocked"
                  : `${blockedCount} of ${activeTargets.length} blocked`}
              </span>
              <span className="fine-print">
                Press a {target.noun} to block it or open it again.
              </span>
            </div>
            <div className="restriction-chip-grid">
              {activeTargets.map((t) => {
                const activeRow = activeByTarget.get(t.id);
                const blocked = Boolean(activeRow);
                return (
                  <div
                    key={t.id}
                    className={`restriction-chip${blocked ? " hatch-off" : ""}`}
                  >
                    {/* The tag names the state, so no aria-pressed. */}
                    <button
                      type="button"
                      className="restriction-chip-toggle"
                      aria-disabled={busy || !ready}
                      // A saved toggle closes the open form, so unsaved edits ask first.
                      onClick={() =>
                        edits.change(() => void quickToggleTarget(t))
                      }
                    >
                      <span className="restriction-chip-name">{t.name}</span>
                      <span className="visually-hidden">: </span>
                      <span className={blocked ? "tag" : "fine-print"}>
                        {blocked ? "Blocked" : "Allowed"}
                      </span>
                    </button>
                    {activeRow && (
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet restriction-chip-edit"
                        disabled={busy}
                        title={
                          activeRow.notes
                            ? `Edit note: ${activeRow.notes}`
                            : `Add note for ${t.name}`
                        }
                        onClick={() =>
                          open(activeRow, {
                            targetId: t.id,
                            active_status: activeRow.active_status,
                            notes: activeRow.notes,
                          })
                        }
                      >
                        {activeRow.notes ? "Note" : "Add note"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

      <div className="toolbar">
        <RecordFilterSelect
          label="Status"
          value={filter}
          disabled={busy}
          onChange={setFilter}
        />
        <div className="toolbar-end">
          <button
            className="btn"
            type="button"
            disabled={
              busy || !ready || !employeeActive || activeTargets.length === 0
            }
            onClick={() => {
              const first =
                activeTargets.find((t) => !restricted.has(t.id)) ??
                activeTargets[0];
              if (first)
                open(null, {
                  targetId: first.id,
                  active_status: "active",
                  notes: null,
                });
            }}
          >
            Add with note
          </button>
        </div>
      </div>
      {activeTargets.length === 0 && (
        <p className="fine-print restrictions-hint">
          No {target.noun} is in use yet, so there is nothing to block.
        </p>
      )}
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        onReload={() => {
          setFeedback(null);
          changed();
        }}
        reloadLabel="Reload restrictions and discard edits"
      />
      {rows.error ? (
        <LoadError message={rows.error} onRetry={rows.reload} />
      ) : rows.data === null || rows.stale ? (
        <p className="status-line">Loading restrictions…</p>
      ) : visible.length === 0 ? (
        <div className="empty">
          <p>
            {filter === "current" || filter === "all"
              ? `No ${target.noun} is blocked.`
              : `No ${target.noun} restrictions match this filter.`}
          </p>
        </div>
      ) : (
        <ul
          className={`ruled-list${rows.loading ? " is-refreshing" : ""}`}
          inert={rows.loading}
          aria-busy={rows.loading}
          aria-label={`${Noun} restrictions for ${employee.display_name}`}
        >
          {visible.map((r) => {
            const targetId = target.targetOf(r);
            const effect = inEffectStatus(r);
            return (
              <li key={r.id} className="emp-restriction">
                <div className="emp-restriction-body">
                  <p className="emp-restriction-title">
                    <strong>{targetName(targetId)}</strong>
                    {!isActive(r) && <RecordStatusTag record={r} />}
                    {effect && <span className="tag">{effect}</span>}
                  </p>
                  {r.notes && <p className="prewrap emp-note">{r.notes}</p>}
                </div>
                {!r.archived_at && (
                  <div className="cluster">
                    <button
                      className="btn btn-sm"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        open(r, {
                          targetId,
                          active_status: r.active_status,
                          notes: r.notes,
                        })
                      }
                    >
                      Edit
                      <span className="visually-hidden">
                        {" "}
                        {targetName(targetId)} restriction
                      </span>
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        edits.change(() => {
                          setDraft(null);
                          setArchive(r);
                        })
                      }
                    >
                      Archive
                      <span className="visually-hidden">
                        {" "}
                        {targetName(targetId)} restriction
                      </span>
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {draft && (
        <RestrictionForm
          formRef={form}
          key={opened}
          label={Noun}
          rowId={draft.row?.id}
          restricted={restricted}
          ready={ready}
          edits={edits}
          initial={draft.values}
          targets={targets}
          employeeActive={employeeActive}
          busy={busy}
          onSave={(values) => {
            void save(values);
          }}
          onCancel={() => {
            setDraft(null);
            focusHeading();
          }}
        />
      )}
      {archive && (
        <Confirmation
          title="Archive restriction?"
          confirmLabel="Archive restriction"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={() => {
            void confirmArchive();
          }}
          onCancel={() => setArchive(null)}
        >
          <p>
            {employee.display_name} will no longer be kept off{" "}
            {targetName(target.targetOf(archive))}. Archiving can&rsquo;t be
            undone.
          </p>
        </Confirmation>
      )}
    </div>
  );
}

function RestrictionForm<T extends RestrictionTargetRecord>({
  formRef,
  label,
  rowId,
  restricted,
  ready,
  edits,
  initial,
  targets,
  employeeActive,
  busy,
  onSave,
  onCancel,
}: {
  formRef: RefObject<HTMLFormElement | null>;
  /** Names the target field: "Shift". */
  label: string;
  rowId: string | undefined;
  restricted: ReadonlyMap<string, string>;
  ready: boolean;
  edits: DraftSwitch;
  initial: RestrictionValues;
  targets: readonly T[];
  employeeActive: boolean;
  busy: boolean;
  onSave: (values: RestrictionValues) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useGuardedDraft(initial, edits);
  const existing = restricted.get(values.targetId);
  const duplicate =
    values.active_status === "active" &&
    existing !== undefined &&
    existing !== rowId;
  const options = targets.filter(
    (t) => t.id === initial.targetId || t.id === values.targetId || isActive(t),
  );
  useRevealOnMount(formRef);
  // A new restriction starts with what to block, a saved one with its notes.
  // The line above already scrolls to the form.
  useEffect(() => {
    formRef.current
      ?.querySelector<HTMLElement>(rowId === undefined ? "select" : "textarea")
      ?.focus({ preventScroll: true });
  }, [formRef, rowId]);
  const duplicateText = `This ${label.toLowerCase()} is already blocked. Choose another one or edit the entry in the list.`;
  useAnnouncement(duplicate ? duplicateText : null, "assertive");
  return (
    <form
      ref={formRef}
      className="panel-quiet restriction-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !duplicate) onSave(values);
      }}
    >
      <fieldset className="form-section" disabled={busy}>
        <legend>
          {rowId === undefined ? "New restriction" : "Edit restriction"}
        </legend>
        <div className="fields">
          <label>
            {label}
            <select
              required
              aria-invalid={duplicate}
              disabled={!employeeActive}
              value={values.targetId}
              onChange={(e) =>
                setValues((v) => ({ ...v, targetId: e.target.value }))
              }
            >
              {options.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {statusSuffix(t)}
                </option>
              ))}
            </select>
          </label>
          <StatusAndNotesFields
            value={values}
            onChange={(patch) =>
              setValues((previous) => ({ ...previous, ...patch }))
            }
          />
        </div>
      </fieldset>
      {duplicate && (
        <div className="notice notice-error">
          <p>{duplicateText}</p>
        </div>
      )}
      <div className="form-actions">
        <button
          className="btn btn-primary"
          type="submit"
          disabled={busy || !ready || duplicate}
        >
          {busy ? "Saving…" : "Save restriction"}
        </button>
        <button
          className="btn btn-quiet"
          type="button"
          disabled={busy}
          onClick={() => edits.change(onCancel)}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
