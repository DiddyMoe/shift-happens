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
import { useMemo, useRef, useState } from "react";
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
import { colorStyle } from "../lib/magnetColor";
import { useRevealOnMount } from "../lib/reveal";

/** A record an employee can be kept off, such as a shift template. */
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
  /** What the employee is kept off, in lower case: "shift template". */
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
  /** The board color shown beside a target's name, for targets that have one. */
  readonly swatch?: (target: T) => string | null;
}

type Mutation = ReturnType<typeof useRecordMutation>;
type RestrictionList<R> = ReturnType<typeof useCommandQuery<readonly R[]>>;

/**
 * Cannot-work restrictions for a target category (shift templates or positions).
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
  const employeeId = params.get("employee") ?? "";
  const [mode, setMode] = useState<"matrix" | "employee">(
    employeeId ? "employee" : "matrix",
  );
  const [seenEmployeeParam, setSeenEmployeeParam] = useState(employeeId);
  if (employeeId !== seenEmployeeParam) {
    setSeenEmployeeParam(employeeId);
    if (employeeId) setMode("employee");
  }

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
  const mutation = useRecordMutation();
  const error = employees.error || targets.error;
  const staff = useMemo(
    () => staffLabels(employees.data ?? []).employees(),
    [employees.data],
  );
  const employee = staff.find((e) => e.id === employeeId);
  const titleId = `${target.sectionId}-title`;
  const loaded = !!employees.data && !!targets.data;
  useAnnouncement(
    !loaded && !error ? `Loading employees and ${target.noun}s…` : null,
  );
  useAnnouncement(
    loaded &&
      !!employees.data?.length &&
      mode === "employee" &&
      employeeId &&
      !employee
      ? "That employee wasn’t found. Choose another employee."
      : null,
    "assertive",
  );

  function switchMode(next: "matrix" | "employee") {
    if (mode === next) return;
    edits.change(() => {
      mutation.setFeedback(null);
      setMode(next);
      if (next === "matrix" && employeeId) setParams({});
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
          <h2 id={titleId}>Employee {target.noun} restrictions</h2>
          <p className="section-lede">
            Keep an employee from being assigned to a {target.noun}. Click any
            cell in the matrix to toggle, or switch to one employee for notes
            and history.
          </p>
        </div>
        <div
          className="segmented"
          role="group"
          aria-label="Restrictions view mode"
        >
          <button
            type="button"
            aria-pressed={mode === "matrix"}
            onClick={() => switchMode("matrix")}
          >
            Staff matrix
          </button>
          <button
            type="button"
            aria-pressed={mode === "employee"}
            onClick={() => switchMode("employee")}
          >
            By employee
          </button>
        </div>
      </header>

      {error && <LoadError message={error} onRetry={reload} />}
      {!employees.data || !targets.data ? (
        !error && (
          <p className="status-line">Loading employees and {target.noun}s…</p>
        )
      ) : employees.data.length === 0 ? (
        <div className="empty">
          <p>
            Add an employee in <Link to="/employees">Employees</Link> to manage{" "}
            {target.noun} restrictions.
          </p>
        </div>
      ) : mode === "matrix" ? (
        <RestrictionsMatrix
          target={target}
          employees={staff.filter(isActive)}
          targets={targets.data.filter(isActive)}
          onOpenEmployee={(id) => {
            setParams({ employee: id });
            setMode("employee");
          }}
        />
      ) : (
        <>
          <div className="toolbar">
            <label className="toolbar-grow">
              Employee
              <select
                value={employeeId}
                disabled={!employees.data || mutation.busy}
                onChange={(e) => {
                  const nextId = e.target.value;
                  edits.change(() => {
                    mutation.setFeedback(null);
                    setParams(nextId ? { employee: nextId } : {});
                  });
                }}
              >
                <option value="">Choose an employee</option>
                {employeeId && employees.data && !employee && (
                  <option value={employeeId}>Employee not found</option>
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
              <p>That employee wasn&rsquo;t found. Choose another employee.</p>
            </div>
          ) : !employee ? (
            <div className="empty">
              <p>Choose an employee to view or edit restrictions.</p>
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
  const [pendingKey, setPendingKey] = useState<string | null>(null);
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
      ? "Loading restriction matrix…"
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

  const rowsFor = (empId: string): readonly R[] =>
    overrides.get(empId) ?? matrixQuery.data?.get(empId) ?? [];

  const needle = textSearchKey(search);
  const filteredEmployees = useMemo(
    () =>
      needle
        ? employees.filter((e) =>
            textSearchKey(e.display_name).includes(needle),
          )
        : employees,
    [employees, needle],
  );

  async function toggleCell(emp: Employee, t: T) {
    const cellKey = `${emp.id}:${t.id}`;
    if (pendingKey) return;
    setPendingKey(cellKey);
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
        setStatusNote(`Allowed ${emp.display_name} on ${t.name}.`);
      } else if (inactiveRow) {
        const updated = readCommandResult(
          await target.update(inactiveRow, {
            targetId: t.id,
            active_status: "active",
            notes: inactiveRow.notes,
          }),
        );
        nextRows = current.map((r) => (r.id === inactiveRow.id ? updated : r));
        setStatusNote(`Restricted ${emp.display_name} from ${t.name}.`);
      } else {
        const created = readCommandResult(
          await target.create(emp.id, {
            targetId: t.id,
            active_status: "active",
            notes: null,
          }),
        );
        nextRows = [...current, created];
        setStatusNote(`Restricted ${emp.display_name} from ${t.name}.`);
      }
      setOverrides((prev) => new Map(prev).set(emp.id, nextRows));
    } catch (err) {
      setActionError({
        message:
          err instanceof Error ? err.message : "Could not update restriction.",
      });
      matrixQuery.reload();
    } finally {
      setPendingKey(null);
    }
  }

  if (targets.length === 0) {
    return (
      <div className="empty">
        <p>Make a {target.noun} active before managing restrictions.</p>
      </div>
    );
  }
  if (employees.length === 0) {
    return (
      <div className="empty">
        <p>No active employees found.</p>
      </div>
    );
  }
  if (matrixQuery.error) {
    return (
      <LoadError message={matrixQuery.error} onRetry={matrixQuery.reload} />
    );
  }
  if (!matrixQuery.data) {
    return <p className="status-line">Loading restriction matrix…</p>;
  }

  const colCounts = new Map<string, number>();
  for (const t of targets) {
    let count = 0;
    for (const emp of employees) {
      if (
        rowsFor(emp.id).some((r) => target.targetOf(r) === t.id && isActive(r))
      )
        count++;
    }
    colCounts.set(t.id, count);
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <label className="toolbar-grow">
          Filter staff
          <input
            type="search"
            placeholder="Search by employee name…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div className="toolbar-end">
          <span className="fine-print" role="status" aria-live="polite">
            {statusNote || "Click any cell to block or allow immediately."}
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
        aria-label={`Staff ${target.noun} restrictions matrix`}
      >
        <table className="data-table restriction-matrix">
          <thead>
            <tr>
              <th scope="col" className="rm-staff-col">
                Employee
              </th>
              {targets.map((t) => {
                const count = colCounts.get(t.id) ?? 0;
                return (
                  <th key={t.id} scope="col" className="rm-target-col">
                    <span className="restriction-name">
                      {target.swatch && (
                        <span
                          className="swatch tpl-chip"
                          style={colorStyle("--swatch", target.swatch(t))}
                          aria-hidden="true"
                        />
                      )}
                      <span>{t.name}</span>
                    </span>
                    {count > 0 && (
                      <span className="rm-col-count">{count} blocked</span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {filteredEmployees.map((emp) => {
              const empRows = rowsFor(emp.id);
              const blockedCount = empRows.filter(isActive).length;
              return (
                <tr key={emp.id}>
                  <th scope="row" className="rm-staff-cell">
                    <button
                      type="button"
                      className="btn-link rm-staff-btn"
                      onClick={() => onOpenEmployee(emp.id)}
                      title="Open detailed restrictions and notes for this employee"
                    >
                      {emp.display_name}
                    </button>
                    {blockedCount > 0 && (
                      <span className="tag tag-warn">{blockedCount}</span>
                    )}
                  </th>
                  {targets.map((t) => {
                    const activeRow = empRows.find(
                      (r) => target.targetOf(r) === t.id && isActive(r),
                    );
                    const isBlocked = Boolean(activeRow);
                    const cellBusy = pendingKey === `${emp.id}:${t.id}`;
                    return (
                      <td key={t.id} className="rm-cell">
                        {/* The text names the state, so no aria-pressed. */}
                        <button
                          type="button"
                          className={`rm-toggle${isBlocked ? " is-blocked" : ""}`}
                          aria-disabled={pendingKey !== null}
                          title={
                            isBlocked
                              ? `${emp.display_name} cannot work ${t.name}${activeRow?.notes ? ` — ${activeRow.notes}` : ""}. Click to allow.`
                              : `${emp.display_name} can work ${t.name}. Click to block.`
                          }
                          onClick={() => void toggleCell(emp, t)}
                        >
                          {cellBusy
                            ? "Saving…"
                            : isBlocked
                              ? "Blocked"
                              : "Allowed"}
                          <span className="visually-hidden">
                            : {emp.display_name} on {t.name}
                          </span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Employee-scoped restriction manager for embedding directly inside the
 * unified Employees → Restrictions hub without repeating the employee picker.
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

  const byId = new Map(targets.map((t) => [t.id, t]));
  const findTarget = (id: string) => byId.get(id);
  const targetName = (id: string) =>
    findTarget(id)?.name ?? `Unavailable ${target.noun}`;
  function inEffectStatus(row: R) {
    const linked = findTarget(target.targetOf(row));
    if (!isActive(row)) return { active: false, text: "Inactive" };
    if (!employeeActive)
      return { active: false, text: "Paused — employee inactive" };
    if (!linked || !isActive(linked))
      return { active: false, text: `Paused — ${target.noun} inactive` };
    return { active: true, text: "In effect" };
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
            success: `Paused restriction on ${t.name} (notes kept).`,
            onSuccess: changed,
          },
        );
      } else {
        await run(() => target.archive(activeRow), {
          success: `Allowed ${t.name}.`,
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
        { success: `Restricted from ${t.name}.`, onSuccess: changed },
      );
    } else {
      await run(
        () =>
          target.create(employee.id, {
            targetId: t.id,
            active_status: "active",
            notes: null,
          }),
        { success: `Restricted from ${t.name}.`, onSuccess: changed },
      );
    }
  }
  async function save(values: RestrictionValues) {
    const row = draft?.row ?? null;
    await run(
      () =>
        row ? target.update(row, values) : target.create(employee.id, values),
      { success: "Restriction saved.", onSuccess: changed },
    );
    focusHeading();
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
            This employee is inactive or archived. You can make a restriction
            inactive or archive it. Adding one, changing its {target.noun}, or
            making it active again needs an active employee.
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
                Quick toggle ({activeByTarget.size} blocked)
              </span>
              <span className="fine-print">
                Click any {target.noun} to block or allow immediately.
              </span>
            </div>
            <div className="restriction-chip-grid">
              {activeTargets.map((t) => {
                const activeRow = activeByTarget.get(t.id);
                const blocked = Boolean(activeRow);
                const swatch = target.swatch ? target.swatch(t) : null;
                return (
                  <div
                    key={t.id}
                    className={`restriction-chip${blocked ? " is-blocked" : ""}`}
                    style={swatch ? colorStyle("--swatch", swatch) : undefined}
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
                      <span
                        className={blocked ? "tag tag-danger" : "tag tag-ok"}
                      >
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
                        {activeRow.notes ? "Note" : "+ Note"}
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
          Make a {target.noun} active before adding a restriction.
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
          <p>No {target.noun} restrictions match this filter.</p>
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
            const linked = findTarget(targetId);
            const effect = inEffectStatus(r);
            return (
              <li key={r.id} className="emp-restriction">
                <div className="emp-restriction-body">
                  <p className="emp-restriction-title">
                    <span className="restriction-name">
                      {linked && target.swatch && (
                        <span
                          className="swatch tpl-chip"
                          style={colorStyle("--swatch", target.swatch(linked))}
                          aria-hidden="true"
                        />
                      )}
                      <strong>{targetName(targetId)}</strong>
                    </span>
                    {!isActive(r) && <RecordStatusTag record={r} />}
                    <span className={effect.active ? "tag tag-danger" : "tag"}>
                      {effect.active ? "Blocked" : effect.text}
                    </span>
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
  /** Names the target field: "Shift template". */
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
  const root = useRef<HTMLFormElement>(null);
  useRevealOnMount(root);
  const duplicateText = `An active restriction already exists for this ${label.toLowerCase()}. Choose another or edit the existing restriction.`;
  useAnnouncement(duplicate ? duplicateText : null, "assertive");
  return (
    <form
      ref={root}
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
