import { RosterImport } from "./RosterImport";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useTablistKeys } from "../hooks/useTablistKeys";
import { formatHours } from "../lib/duration";
import {
  archiveEmployee,
  createEmployee,
  deleteEmployee,
  employeeData,
  employmentLabels,
  getEmployee,
  getEmploymentDefaults,
  listEmployees,
  periodLabels,
  previewEmploymentDefaults,
  resetEmploymentDefaults,
  updateEmployee,
  type Employee,
  type EmployeeData,
  type EmployeeDeletion,
  type EmploymentDefaults,
  type EmploymentType,
  type RecordFilter,
  type ResetPreview,
} from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import { errorText, mutationFeedback } from "../lib/recordFeedback";
import {
  Confirmation,
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
  SaveStatusPill,
} from "../RecordControls";
import {
  getScheduleDashboard,
  listAssignments,
  type Assignment,
} from "../lib/schedules";
import { EmployeeSchedule } from "./EmployeeSchedule";
import { EmployeeForm } from "./EmployeeForm";
import { EmployeeRestrictions } from "./EmployeeRestrictions";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { assignmentWord, availabilityLabel, minimumDetail } from "./format";
import { LabelSelect } from "./LabelSelect";

type EmployeeTab = "profile" | "eligibility" | "restrictions" | "schedule";
type SwitchTarget =
  | { kind: "employee"; employee: Employee }
  | { kind: "new" }
  | { kind: "close" }
  | { kind: "link"; to: string };
const typeFilterLabels = { all: "All types", ...employmentLabels };

/** The value after it has stopped changing for `delay` ms, so typing in the
 * search box runs one query per pause instead of one per keystroke. */
function useSettledValue<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/** The minimum for a list row, e.g. "minimum 40 h each workweek". */
function MinimumPhrase({ rule }: { rule: EmploymentDefaults }) {
  if (rule.minimum_period === "none") return <>no minimum</>;
  const period = periodLabels[rule.minimum_period].toLowerCase();
  return rule.minimum_paid_minutes !== null ? (
    <>
      minimum{" "}
      <span className="display">{formatHours(rule.minimum_paid_minutes)}</span>{" "}
      {period}
    </>
  ) : (
    <>
      minimum <span className="display">{rule.minimum_assignment_count}</span>{" "}
      {assignmentWord(rule.minimum_assignment_count)} {period}
    </>
  );
}

function newEmployee(defaults: EmploymentDefaults): EmployeeData {
  return {
    first_name: "",
    last_name: "",
    display_name: "",
    employment_type: "full_time",
    active_status: "active",
    holiday_group: "none",
    can_work_day_shift: true,
    can_work_evening_shift: true,
    can_work_night_shift: false,
    can_work_weekdays: true,
    can_work_weekends: true,
    can_work_holidays: true,
    can_work_ortho_or: false,
    preferred_time_of_day: null,
    ...defaults,
    maximum_paid_minutes: null,
    maximum_period: "none",
    weekend_rotation_pattern: "none",
    weekend_rotation_anchor_date: null,
    notes: null,
  };
}

export function Employees() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const dashboard = useCommandQuery("schedule", getScheduleDashboard);
  const schedule = dashboard.data?.shown?.schedule ?? null;
  const assigned = useCommandQuery(schedule?.id ?? null, () =>
    listAssignments(schedule?.id ?? ""),
  );
  const scheduled = useMemo(() => {
    const byEmployee = new Map<
      string,
      { minutes: number; shifts: Assignment[] }
    >();
    if (!schedule || assigned.stale) return byEmployee;
    for (const a of assigned.data ?? []) {
      const id = a.assigned_employee_id;
      if (!id || a.open_shift) continue;
      const item = byEmployee.get(id) ?? { minutes: 0, shifts: [] };
      item.minutes += a.shift_paid_minutes_snapshot;
      item.shifts.push(a);
      byEmployee.set(id, item);
    }
    for (const item of byEmployee.values())
      item.shifts.sort((a, b) =>
        a.actual_start_datetime.localeCompare(b.actual_start_datetime),
      );
    return byEmployee;
  }, [assigned.data, assigned.stale, schedule]);
  const [filter, setFilter] = useState<RecordFilter>(() =>
    searchParams.get("show") === "archived" ? "archived" : "current",
  );
  const [employmentType, setEmploymentType] = useState<EmploymentType | "all">(
    "all",
  );
  const [search, setSearch] = useState("");
  const searchQuery = useSettledValue(search, 200);
  const list = useCommandQuery(
    JSON.stringify([filter, employmentType, searchQuery]),
    () =>
      listEmployees(
        filter,
        employmentType === "all" ? null : employmentType,
        searchQuery,
      ),
  );
  // A save that finishes after you left and came back shows in the list.
  useOtherScreenChanges(() => {
    list.reload();
    dashboard.reload();
    assigned.reload();
  });
  const [detailTab, setDetailTab] = useState<EmployeeTab>(() =>
    searchParams.get("tab") === "restrictions" ? "restrictions" : "profile",
  );
  const [selection, setSelection] = useState<{
    employee: Employee | null;
    draft: EmployeeData;
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(0);
  const [formDirty, setFormDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<SwitchTarget | null>(null);
  const saveActionRef = useRef<(() => boolean) | null>(null);
  const afterSaveRef = useRef<SwitchTarget | null>(null);
  function leaveProfile(to: string) {
    if (busy) return false;
    if (!formDirty) return true;
    setPendingSwitch({ kind: "link", to });
    return false;
  }
  // Changes only when a different record is opened, not when one is saved.
  const [formKey, setFormKey] = useState(0);
  const [reading, setReading] = useState(false);
  const mutation = useRecordMutation();
  const { feedback, setFeedback, run } = mutation;
  const busy = mutation.busy || reading;
  const [confirmation, setConfirmation] = useState<
    | { kind: "archive"; employee: Employee }
    | { kind: "delete"; employee: Employee; preview: EmployeeDeletion }
    | { kind: "reset"; preview: ResetPreview }
    | null
  >(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const focusAfterRender = useFocusAfterRender();

  // Support `?employee=<id>&tab=restrictions` deep-links from other screens.
  const deepLinkedId = searchParams.get("employee");
  const deepLinkedTab = searchParams.get("tab");
  const deepLinkKey = deepLinkedId
    ? `${deepLinkedId}:${deepLinkedTab ?? ""}`
    : null;
  const [appliedDeepLink, setAppliedDeepLink] = useState<string | null>(null);
  if (deepLinkKey && deepLinkKey !== appliedDeepLink && list.data) {
    const found = list.data.find((e) => e.id === deepLinkedId);
    if (found) {
      setAppliedDeepLink(deepLinkKey);
      setSelection({ employee: found, draft: employeeData(found) });
      setFormKey((k) => k + 1);
      if (deepLinkedTab === "schedule") setDetailTab("schedule");
      else if (deepLinkedTab === "restrictions") setDetailTab("restrictions");
      else if (deepLinkedTab === "eligibility") setDetailTab("eligibility");
    }
  }

  const availableTabs: readonly EmployeeTab[] = selection?.employee
    ? ["profile", "eligibility", "restrictions", "schedule"]
    : ["profile", "eligibility"];
  const onTabKeyDown = useTablistKeys(availableTabs, detailTab, setDetailTab);

  function open(employee: Employee | null, draft: EmployeeData) {
    setSelection({ employee, draft });
    setFormDirty(false);
    setDetailTab((prev) =>
      !employee && (prev === "restrictions" || prev === "schedule")
        ? "profile"
        : prev,
    );
    setFormKey((k) => k + 1);
    setFeedback(null);
  }
  function choose(employee: Employee) {
    const current = selection?.employee;
    if (current?.id === employee.id && employee.revision <= current.revision)
      return;
    if (formDirty) {
      setPendingSwitch({ kind: "employee", employee });
      return;
    }
    open(employee, employeeData(employee));
  }
  function show(employee: Employee) {
    setSelection({ employee, draft: employeeData(employee) });
    setFormDirty(false);
    list.reload();
  }
  function closeImmediate() {
    const id = selection?.employee?.id;
    setSelection(null);
    setFormDirty(false);
    setFeedback(null);
    focusAfterRender(
      () =>
        listRef.current?.querySelector<HTMLElement>(
          `[data-employee="${CSS.escape(id ?? "")}"]`,
        ) ?? addButton.current,
    );
  }
  function close() {
    if (formDirty) {
      setPendingSwitch({ kind: "close" });
      return;
    }
    closeImmediate();
  }
  async function read(action: () => Promise<void>) {
    setReading(true);
    setFeedback(null);
    try {
      await action();
    } catch (error) {
      setFeedback({ message: errorText(error), stale: false, failed: true });
    } finally {
      setReading(false);
    }
  }
  function addEmployeeImmediate() {
    void read(async () => {
      const defaults = readCommandResult(
        await getEmploymentDefaults("full_time"),
      );
      open(null, newEmployee(defaults));
    });
  }
  function addEmployee() {
    if (formDirty) {
      setPendingSwitch({ kind: "new" });
      return;
    }
    addEmployeeImmediate();
  }
  function reloadSelected() {
    const employee = selection?.employee;
    if (!employee) return;
    void read(async () => {
      show(readCommandResult(await getEmployee(employee.id)));
      focusAfterRender(() => heading.current, true);
      setFeedback({
        message: "Loaded the latest saved version.",
        stale: false,
        failed: false,
      });
    });
  }
  function previewReset(employee: Employee) {
    void read(async () => {
      const result = await previewEmploymentDefaults(employee);
      if (result.status === "success" || result.status === "no_change")
        setConfirmation({ kind: "reset", preview: result.data });
      else mutationFeedback(result, () => {}, setFeedback, "");
    });
  }
  function save(data: EmployeeData) {
    const employee = selection?.employee ?? null;
    void run(
      () => (employee ? updateEmployee(employee, data) : createEmployee(data)),
      {
        success: "Employee saved.",
        onSuccess: (saved) => {
          const next = afterSaveRef.current;
          afterSaveRef.current = null;
          if (next) {
            list.reload();
            if (next.kind === "close") closeImmediate();
            else if (next.kind === "new") addEmployeeImmediate();
            else if (next.kind === "link") void navigate(next.to);
            else open(next.employee, employeeData(next.employee));
            return;
          }
          show(saved);
          focusAfterRender(() => heading.current, true);
        },
        onFailure: () => {
          afterSaveRef.current = null;
        },
      },
    );
  }
  function archive(employee: Employee) {
    void run(() => archiveEmployee(employee), {
      success: "Employee archived.",
      onSuccess: (saved) => {
        show(saved);
        setConfirmation(null);
        focusAfterRender(() => heading.current);
      },
      onFailure: () => setConfirmation(null),
    });
  }
  function previewDelete(employee: Employee) {
    void read(async () => {
      const result = await deleteEmployee(employee, false);
      if (result.status === "requires_confirmation")
        setConfirmation({ kind: "delete", employee, preview: result.data });
      else mutationFeedback(result, () => {}, setFeedback, "");
    });
  }
  function remove(employee: Employee) {
    void run(() => deleteEmployee(employee, true), {
      success: `${employee.display_name} deleted.`,
      onSuccess: () => {
        setConfirmation(null);
        closeImmediate();
        list.reload();
      },
      onFailure: () => setConfirmation(null),
    });
  }
  function reset(preview: ResetPreview) {
    void run(() => resetEmploymentDefaults(preview), {
      success: `Reset to ${employmentLabels[preview.employment_type]} defaults.`,
      onSuccess: (saved) => {
        show(saved);
        setConfirmation(null);
      },
      onFailure: () => setConfirmation(null),
    });
  }

  const selectedSchedule = selection?.employee
    ? scheduled.get(selection.employee.id)
    : null;
  return (
    <section aria-labelledby="page-title" className="page">
      <header className="page-header">
        <div className="page-heading">
          <h1 id="page-title">Employees</h1>
          <p className="page-lede">
            Staff profiles, hour targets, rotations, and scheduling
            restrictions.
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              setImported(0);
              setImporting(true);
            }}
          >
            Import roster…
          </button>
          <button
            ref={addButton}
            className="btn btn-primary"
            type="button"
            disabled={busy}
            onClick={addEmployee}
          >
            Add employee
          </button>
        </div>
      </header>
      {importing && (
        <RosterImport
          onClose={() => setImporting(false)}
          onSaved={(n) => {
            setImported(n);
            setImporting(false);
            setSearch("");
            setFilter("current");
            setEmploymentType("all");
            list.reload();
          }}
        />
      )}
      {imported > 0 && (
        <div className="notice notice-success" role="status">
          Imported {imported} {imported === 1 ? "employee" : "employees"}.
          Review eligibility and hours before generating.{" "}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setImported(0)}
          >
            Dismiss
          </button>
        </div>
      )}
      <div className="toolbar">
        <label className="grow">
          Search names
          <input
            type="search"
            maxLength={240}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <RecordFilterSelect
          label="Status"
          value={filter}
          onChange={setFilter}
        />
        <LabelSelect
          label="Employment type"
          labels={typeFilterLabels}
          value={employmentType}
          onChange={setEmploymentType}
        />
        {(filter !== "current" ||
          employmentType !== "all" ||
          search.trim() !== "") && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => {
              setFilter("current");
              setEmploymentType("all");
              setSearch("");
            }}
          >
            Reset filters
          </button>
        )}
      </div>
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        errorsOnly={selection !== null}
        onReload={reloadSelected}
        reloadLabel="Reload latest employee and discard edits"
      />
      <div className="split">
        <div className="split-list">
          {list.error ? (
            <div className="emp-list-state">
              <LoadError message={list.error} onRetry={list.reload} />
            </div>
          ) : list.data === null ? (
            <div className="emp-list-state">
              <p role="status" className="status-line">
                Loading employees…
              </p>
            </div>
          ) : list.data.length === 0 ? (
            <div className="emp-list-state">
              <p className="muted">No employees match these filters.</p>
            </div>
          ) : (
            <>
              <p className="split-list-header">
                <span>
                  <span className="display">{list.data.length}</span>{" "}
                  {list.data.length === 1 ? "employee" : "employees"}
                </span>
              </p>
              <ul
                ref={listRef}
                className="record-list"
                aria-label="Employees"
                aria-busy={list.loading}
              >
                {list.data.map((employee) => {
                  const selected = selection?.employee?.id === employee.id;
                  return (
                    <li key={employee.id}>
                      <button
                        type="button"
                        disabled={busy}
                        className={`record-item${selected ? " is-selected" : ""}`}
                        aria-current={selected ? "true" : undefined}
                        data-employee={employee.id}
                        onClick={() => choose(employee)}
                      >
                        <span className="record-title">
                          {employee.display_name}
                          {selected && formDirty && (
                            <span
                              className="dirty-dot"
                              title="Unsaved changes"
                              aria-label="Unsaved changes"
                            />
                          )}
                          <RecordStatusTag record={employee} />
                        </span>
                        <span className="record-meta">
                          {employmentLabels[employee.employment_type]}{" "}
                          {schedule && assigned.data && !assigned.stale && (
                            <span
                              className="tag employee-hours"
                              title={schedule.name + " scheduled hours"}
                            >
                              {formatHours(
                                scheduled.get(employee.id)?.minutes ?? 0,
                              )}
                            </span>
                          )}{" "}
                          ·
                          <MinimumPhrase rule={employee} />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
        <div className="split-detail">
          {selection ? (
            <>
              <div className="detail-header">
                <div>
                  <h2 ref={heading} tabIndex={-1}>
                    {selection.employee
                      ? selection.employee.display_name
                      : "New employee"}
                  </h2>
                </div>
                <div className="cluster">
                  <SaveStatusPill dirty={formDirty} feedback={feedback} />
                  {selection.employee && (
                    <RecordStatusTag record={selection.employee} />
                  )}
                  <button
                    type="button"
                    className="btn btn-quiet"
                    disabled={busy}
                    onClick={close}
                  >
                    Close
                  </button>
                </div>
              </div>
              <div
                className="tabs"
                role="tablist"
                aria-label="Employee sections"
                onKeyDown={onTabKeyDown}
              >
                <button
                  type="button"
                  role="tab"
                  className="tab"
                  aria-selected={detailTab === "profile"}
                  onClick={() => setDetailTab("profile")}
                >
                  Profile &amp; Hours
                </button>
                <button
                  type="button"
                  role="tab"
                  className="tab"
                  aria-selected={detailTab === "eligibility"}
                  onClick={() => setDetailTab("eligibility")}
                >
                  Eligibility &amp; Rotation
                </button>
                {selection.employee && (
                  <button
                    type="button"
                    role="tab"
                    className="tab"
                    aria-selected={detailTab === "restrictions"}
                    onClick={() => setDetailTab("restrictions")}
                  >
                    Restrictions
                  </button>
                )}
                {selection.employee && (
                  <button
                    type="button"
                    role="tab"
                    className="tab"
                    aria-selected={detailTab === "schedule"}
                    onClick={() => setDetailTab("schedule")}
                  >
                    Schedule &amp; Time Off
                  </button>
                )}
              </div>
              <div
                hidden={
                  detailTab === "restrictions" || detailTab === "schedule"
                }
              >
                <EmployeeForm
                  key={formKey}
                  initial={selection.draft}
                  employee={selection.employee}
                  section={
                    detailTab === "eligibility" ? "eligibility" : "profile"
                  }
                  busy={busy}
                  onSave={save}
                  onClose={close}
                  onSwitchSection={(nextSec) => setDetailTab(nextSec)}
                  onDirtyChange={setFormDirty}
                  saveActionRef={saveActionRef}
                  onArchive={() => {
                    if (selection.employee)
                      setConfirmation({
                        kind: "archive",
                        employee: selection.employee,
                      });
                  }}
                  onDelete={() => {
                    if (selection.employee) previewDelete(selection.employee);
                  }}
                  onReset={() => {
                    if (selection.employee) previewReset(selection.employee);
                  }}
                />
              </div>
              {detailTab === "schedule" && selection.employee && (
                <EmployeeSchedule
                  employeeId={selection.employee.id}
                  schedule={schedule}
                  minutes={selectedSchedule?.minutes ?? 0}
                  shifts={selectedSchedule?.shifts ?? []}
                  loading={dashboard.loading || assigned.loading}
                  error={dashboard.error || assigned.error}
                  onRetry={() => {
                    dashboard.reload();
                    assigned.reload();
                  }}
                  onLeave={leaveProfile}
                />
              )}
              {detailTab === "restrictions" && selection.employee && (
                <EmployeeRestrictions
                  key={selection.employee.id}
                  employee={selection.employee}
                />
              )}
            </>
          ) : (
            <div className="split-empty">
              <h2>Select an employee</h2>
              <p>
                Choose a staff member from the list to view or edit their
                profile, or add a new employee.
              </p>
            </div>
          )}
        </div>
      </div>
      {confirmation?.kind === "archive" && (
        <Confirmation
          title={`Archive ${confirmation.employee.display_name}?`}
          confirmLabel="Archive"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={() => archive(confirmation.employee)}
          onCancel={() => setConfirmation(null)}
        >
          <p>
            {confirmation.employee.display_name} won&rsquo;t be available for
            new schedules. Archiving can&rsquo;t be undone. Past schedules keep
            their copy.
          </p>
        </Confirmation>
      )}
      {confirmation?.kind === "delete" && (
        <Confirmation
          title={`Delete ${confirmation.preview.display_name}?`}
          confirmLabel="Delete employee"
          busyLabel="Deleting…"
          danger
          busy={busy}
          onConfirm={() => remove(confirmation.employee)}
          onCancel={() => setConfirmation(null)}
        >
          <p>{deletionSummary(confirmation.preview)}</p>
        </Confirmation>
      )}
      {confirmation?.kind === "reset" && (
        <Confirmation
          title={`Reset to ${employmentLabels[confirmation.preview.employment_type]} defaults?`}
          confirmLabel="Reset"
          busyLabel="Resetting…"
          busy={busy}
          onConfirm={() => reset(confirmation.preview)}
          onCancel={() => setConfirmation(null)}
        >
          <dl className="facts emp-reset-facts">
            <div>
              <dt>Current minimum</dt>
              <dd>{minimumDetail(confirmation.preview.before)}</dd>
            </div>
            <div>
              <dt>New minimum</dt>
              <dd>{minimumDetail(confirmation.preview.after)}</dd>
            </div>
            <div>
              <dt>Current availability rule</dt>
              <dd>
                {availabilityLabel(
                  confirmation.preview.before.requires_explicit_availability,
                )}
              </dd>
            </div>
            <div>
              <dt>New availability rule</dt>
              <dd>
                {availabilityLabel(
                  confirmation.preview.after.requires_explicit_availability,
                )}
              </dd>
            </div>
          </dl>
          <p>
            Only the minimum and the availability rule change. Unsaved edits to
            this employee are discarded.
          </p>
        </Confirmation>
      )}
      {pendingSwitch && (
        <DirtySwitchDialog
          subject={selection?.employee?.display_name ?? "this new employee"}
          busy={busy}
          onSaveAndContinue={() => {
            const next = pendingSwitch;
            setPendingSwitch(null);
            afterSaveRef.current = next;
            const started = saveActionRef.current?.() ?? false;
            if (!started) afterSaveRef.current = null;
          }}
          onDiscard={() => {
            const next = pendingSwitch;
            setPendingSwitch(null);
            if (next.kind === "close") closeImmediate();
            else if (next.kind === "new") addEmployeeImmediate();
            else if (next.kind === "link") void navigate(next.to);
            else open(next.employee, employeeData(next.employee));
          }}
          onCancel={() => setPendingSwitch(null)}
        />
      )}
    </section>
  );
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

function deletionSummary(preview: EmployeeDeletion): string {
  const parts = [
    [preview.availability_count, "availability entry", "availability entries"],
    [preview.pto_count, "time off entry", "time off entries"],
    [preview.restriction_count, "restriction", "restrictions"],
  ] as const;
  const owned = parts
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => plural(count, one, many));
  const last = owned.pop();
  const list = owned.length ? `${owned.join(", ")} and ${last}` : last;
  return `${preview.display_name}${list ? ` and their ${list}` : ""} will be permanently deleted. This can’t be undone.`;
}
