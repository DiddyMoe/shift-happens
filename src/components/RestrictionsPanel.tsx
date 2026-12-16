import {
  type ActiveStatus,
  type RecordFilter,
  isActive,
  statusSuffix,
} from "../lib/records";
import { capitalize } from "../lib/text";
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
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { listEmployees, type Employee } from "../lib/employees";
import type { CommandResult } from "../lib/ipc";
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
  readonly list: (
    employeeId: string,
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
 * Cannot-work restrictions for one employee at a time. The employee comes
 * from the `?employee=` search parameter, so other screens can link here.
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
  // An employee saved elsewhere shows here with its current name and status.
  useOtherScreenChanges(reload);
  const mutation = useRecordMutation();
  const error = employees.error || targets.error;
  const staff = useMemo(
    () => staffLabels(employees.data ?? []).employees(),
    [employees.data],
  );
  const employee = staff.find((e) => e.id === employeeId);
  const titleId = `${target.sectionId}-title`;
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
            Keep an employee from being assigned to a {target.noun}.
          </p>
        </div>
      </header>
      <div className="toolbar">
        <label className="toolbar-grow">
          Employee
          <select
            value={employeeId}
            disabled={!employees.data || mutation.busy}
            onChange={(e) => {
              mutation.setFeedback(null);
              setParams(e.target.value ? { employee: e.target.value } : {});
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
      {/* A failed refresh keeps the last lists, and any open restriction. */}
      {error && <LoadError message={error} onRetry={reload} />}
      {!employees.data || !targets.data ? (
        !error && (
          <p className="status-line" role="status">
            Loading employees and {target.noun}s…
          </p>
        )
      ) : employees.data.length === 0 ? (
        <div className="empty">
          <p>
            Add an employee in <Link to="/employees">Employees</Link> to manage{" "}
            {target.noun} restrictions.
          </p>
        </div>
      ) : employeeId && !employee ? (
        <div className="notice notice-error" role="alert">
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
    </section>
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
  sourceRefresh = 0,
}: {
  target: RestrictionTarget<T, R>;
  employee: Employee;
  edits: DraftSwitch;
  currentRows: RestrictionList<R>;
  sourceRefresh?: number | undefined;
}) {
  const targets = useCommandQuery(
    `emp-targets:${target.sectionId}:${sourceRefresh}`,
    () => target.listTargets(),
  );
  useOtherScreenChanges(targets.reload);
  const mutation = useRecordMutation();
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
        />
      ) : (
        !targets.error && (
          <p className="status-line" role="status">
            Loading {target.noun}s…
          </p>
        )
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
}: {
  target: RestrictionTarget<T, R>;
  employee: Employee;
  targets: readonly T[];
  mutation: Mutation;
  edits: DraftSwitch;
  currentRows?: RestrictionList<R>;
  sourcesReady: boolean;
}) {
  const { busy, feedback, setFeedback, run } = mutation;
  const [filter, setFilter] = useState<RecordFilter>("current");
  // The visible filter must never hide a duplicate from the editor. Include
  // archived records only when the list actually needs them.
  const scope = filter === "archived" || filter === "all" ? "all" : "current";
  // In Employees the tab badge has already requested the current list.
  const shared = scope === "current" ? currentRows : undefined;
  const local = useCommandQuery(
    shared ? null : JSON.stringify([employee.id, scope]),
    () => target.list(employee.id, scope),
  );
  useOtherScreenChanges(local.reload);
  const rows = shared ?? local;
  const ready = sourcesReady && !!rows.currentData;
  const visible = useMemo(
    () =>
      rows.data?.filter((r) => {
        if (filter === "all") return true;
        if (filter === "archived") return r.archived_at !== null;
        return (
          r.archived_at === null &&
          (filter === "current" || r.active_status === filter)
        );
      }) ?? [],
    [rows.data, filter],
  );
  const [draft, setDraft] = useState<{
    row: R | null;
    values: RestrictionValues;
  } | null>(null);
  // Each opened draft gets a fresh form, even for the same row.
  const [opened, setOpened] = useState(0);
  const [archive, setArchive] = useState<R | null>(null);
  // Focus returns to the heading once a form or dialog closes, instead of
  // falling to the page when the focused control disappears.
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = () => focusAfterRender(() => heading.current);
  const employeeActive = isActive(employee);
  const activeTargets = targets.filter(isActive);
  const restricted = useMemo(() => {
    const ids = new Map<string, string>();
    for (const row of rows.data ?? [])
      if (isActive(row)) ids.set(target.targetOf(row), row.id);
    return ids;
  }, [rows.data, target]);
  const byId = new Map(targets.map((t) => [t.id, t]));
  const findTarget = (id: string) => byId.get(id);
  const targetName = (id: string) =>
    findTarget(id)?.name ?? `Unavailable ${target.noun}`;
  function inEffect(row: R) {
    const linked = findTarget(target.targetOf(row));
    if (!isActive(row)) return "No";
    if (!employeeActive) return "No — employee not active";
    if (!linked || !isActive(linked)) return `No — ${target.noun} not active`;
    return "Yes";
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
    <div className="restrictions">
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
      <div className="toolbar">
        <RecordFilterSelect
          label="Restriction status"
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
            Add restriction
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
        <p className="status-line" role="status">
          Loading restrictions…
        </p>
      ) : visible.length === 0 ? (
        <div className="empty">
          <p>No restrictions match this filter.</p>
        </div>
      ) : (
        <div
          className={`table-wrap${rows.loading ? " is-refreshing" : ""}`}
          inert={rows.loading}
          aria-busy={rows.loading}
          tabIndex={0}
          role="region"
          aria-label={`${Noun} restrictions for ${employee.display_name}`}
        >
          <table className="data-table restrictions-table">
            <thead>
              <tr>
                <th scope="col">Restriction</th>
                <th scope="col">Status</th>
                <th scope="col">In effect</th>
                <th scope="col">Notes</th>
                <th scope="col" className="actions">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const targetId = target.targetOf(r);
                const linked = findTarget(targetId);
                return (
                  <tr key={r.id}>
                    <td>
                      <span className="restriction-name">
                        {linked && target.swatch && (
                          <span
                            className="swatch tpl-chip"
                            style={colorStyle(
                              "--swatch",
                              target.swatch(linked),
                            )}
                            aria-hidden="true"
                          />
                        )}
                        <span>
                          Cannot work <strong>{targetName(targetId)}</strong>
                        </span>
                      </span>
                    </td>
                    <td>
                      {isActive(r) ? "Active" : <RecordStatusTag record={r} />}
                    </td>
                    <td>{inEffect(r)}</td>
                    <td>
                      {r.notes && <span className="prewrap">{r.notes}</span>}
                    </td>
                    <td className="actions">
                      {!r.archived_at && (
                        <>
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
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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
  // The saved and the chosen target stay listed even when no longer active,
  // so the list always shows what Save sends.
  const options = targets.filter(
    (t) => t.id === initial.targetId || t.id === values.targetId || isActive(t),
  );
  const root = useRef<HTMLFormElement>(null);
  useRevealOnMount(root);
  return (
    <form
      ref={root}
      className="panel restriction-form"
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
      <div className="form-actions">
        {duplicate && (
          <p role="alert">
            An active restriction already exists for this {label.toLowerCase()}.
            Choose another or edit the existing restriction.
          </p>
        )}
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
