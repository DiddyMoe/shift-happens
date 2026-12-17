import { isActive, type RecordFilter } from "../lib/records";
import { pendingDrafts, useWindowDraft } from "../hooks/useWindowDraft";
import { useDraftSwitch } from "../hooks/useDraftSwitch";
import { RosterImport } from "./RosterImport";
import { useId, useMemo, useRef, useState } from "react";
import { staffLabels, staffSearchIndex } from "../lib/staffLabels";
import { useBlocker, useSearchParams } from "react-router";
import {
  RecordStatusTag,
  UnsavedIndicator,
} from "../components/RecordStatusTag";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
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
  listEmployeeAssignments,
  type Schedule,
} from "../lib/schedules";
import { localDateOrdinal, parseLocalDate } from "../lib/localDate";
import { useAnnouncement } from "../lib/announce";
import { EmployeeSchedule } from "./EmployeeSchedule";
import { SetScheduleSection } from "./SetScheduleSection";
import { EmployeeForm } from "./EmployeeForm";
import { EmployeeRestrictions } from "./EmployeeRestrictions";
import { RoleMatrix } from "./RoleMatrix";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { assignmentWord, availabilityLabel, minimumDetail } from "./format";
import { plural } from "../lib/text";

type EmployeeTab = "profile" | "eligibility" | "restrictions" | "schedule";
type SwitchTarget =
  | { kind: "employee"; employee: Employee }
  | { kind: "new" }
  | { kind: "close" }
  | { kind: "link"; proceed: () => void };

function staffInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

function capMicroSummary(emp: Employee): string {
  const parts: string[] = [];
  if (emp.can_work_day_shift) parts.push("D");
  if (emp.can_work_evening_shift) parts.push("E");
  if (emp.can_work_night_shift) parts.push("N");
  if (emp.can_work_ortho_or) parts.push("OR");
  return parts.join("·");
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

/** A paid-hours minimum scaled to a schedule's dates, or null without one. */
function minimumForSchedule(
  rule: EmploymentDefaults,
  schedule: Pick<Schedule, "start_date" | "end_date">,
): number | null {
  if (rule.minimum_period === "none" || rule.minimum_paid_minutes === null)
    return null;
  const start = parseLocalDate(schedule.start_date);
  const end = parseLocalDate(schedule.end_date);
  if (!start.ok || !end.ok) return null;
  const days = localDateOrdinal(end.value) - localDateOrdinal(start.value) + 1;
  const periodDays = rule.minimum_period === "week" ? 7 : 14;
  const minutes = (rule.minimum_paid_minutes * days) / periodDays;
  return minutes > 0 ? minutes : null;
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
  const [params] = useSearchParams();
  // A new profile link starts with its own filters, selection and tab.
  return <EmployeeDirectory key={params.toString()} searchParams={params} />;
}

function EmployeeDirectory({
  searchParams,
}: {
  searchParams: URLSearchParams;
}) {
  const dashboard = useCommandQuery("schedule", () =>
    getScheduleDashboard(false, true),
  );
  const schedule = dashboard.data?.shown?.schedule ?? null;
  const minutes =
    !dashboard.loading && !dashboard.error
      ? dashboard.data?.employee_minutes
      : null;
  const [filter, setFilter] = useState<RecordFilter>(() =>
    searchParams.get("show") === "archived" ? "archived" : "current",
  );
  const [employmentType, setEmploymentType] = useState<EmploymentType | "all">(
    "all",
  );
  const [facet, setFacet] = useState<"all" | "night" | "weekend" | "explicit">(
    "all",
  );
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"profiles" | "matrix">("profiles");
  // The role matrix hides the status filter and shows active staff only, so
  // it never reads a list that can hold no active employees.
  const listFilter: RecordFilter =
    viewMode === "matrix" && (filter === "inactive" || filter === "archived")
      ? "current"
      : filter;
  const list = useCommandQuery(listFilter, () =>
    listEmployees(listFilter, null, ""),
  );
  const { label } = useMemo(() => staffLabels(list.data ?? []), [list.data]);
  const findStaff = useMemo(
    () => staffSearchIndex(list.data ?? [], label),
    [list.data, label],
  );
  const visible = useMemo(() => {
    let matches = findStaff(search);
    if (employmentType !== "all") {
      matches = matches.filter((e) => e.employment_type === employmentType);
    }
    if (facet === "night") {
      matches = matches.filter((e) => e.can_work_night_shift);
    } else if (facet === "weekend") {
      matches = matches.filter((e) => e.can_work_weekends);
    } else if (facet === "explicit") {
      matches = matches.filter((e) => e.requires_explicit_availability);
    }
    return matches;
  }, [findStaff, search, employmentType, facet]);
  const roster = useMemo(() => {
    const counts = {
      total: 0,
      full_time: 0,
      part_time: 0,
      prn: 0,
      night: 0,
      weekend: 0,
      explicit: 0,
    };
    const source =
      viewMode === "matrix"
        ? (list.data ?? []).filter(isActive)
        : (list.data ?? []);
    for (const e of source) {
      counts.total++;
      counts[e.employment_type]++;
      if (e.can_work_night_shift) counts.night++;
      if (e.can_work_weekends) counts.weekend++;
      if (e.requires_explicit_availability) counts.explicit++;
    }
    return counts;
  }, [list.data, viewMode]);
  const showRoster = !list.stale && roster.total > 0;
  // A save that finishes after you left and came back shows in the list.
  useOtherScreenChanges(() => {
    list.reload();
    dashboard.reload();
  });
  const [detailTab, setDetailTab] = useState<EmployeeTab>("profile");
  const [selection, setSelection] = useState<{
    employee: Employee | null;
    draft: EmployeeData;
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(0);
  const importedNotice =
    imported > 0
      ? `Imported ${imported} ${imported === 1 ? "employee" : "employees"}. Review eligibility and hours before generating.`
      : "";
  useAnnouncement(importedNotice);
  const [formDirty, setFormDirty] = useState(false);
  const [localSwitch, setPendingSwitch] = useState<SwitchTarget | null>(null);
  const saveActionRef = useRef<(() => boolean) | null>(null);
  const afterSaveRef = useRef<SwitchTarget | null>(null);
  // Guards the inline editor on the Restrictions or Schedule tab.
  const restrictions = useDraftSwitch();
  const dirty = formDirty || restrictions.dirty;
  const inlineDraft = detailTab === "schedule" ? "set schedule" : "restriction";
  const inlineDrafts =
    detailTab === "schedule" ? "set schedule" : "restrictions";
  useWindowDraft(
    dirty,
    (restrictions.dirty
      ? formDirty
        ? `profile and ${inlineDrafts} for `
        : `${inlineDrafts} for `
      : "profile for ") +
      (selection?.employee?.display_name ?? "a new employee"),
  );
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !!pendingDrafts() &&
      (currentLocation.pathname !== nextLocation.pathname ||
        nextLocation.search !== currentLocation.search),
  );
  const pendingSwitch: SwitchTarget | null =
    blocker.state === "blocked"
      ? { kind: "link", proceed: blocker.proceed }
      : localSwitch;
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
  const [deepLinkedId, setDeepLinkedId] = useState(
    searchParams.get("employee"),
  );
  const deepLinkedTab = searchParams.get("tab");
  // Resolve once. A later filter change must never replace an open draft.
  if (
    deepLinkedId &&
    list.data &&
    !list.loading &&
    !list.error &&
    !list.stale
  ) {
    setDeepLinkedId(null);
    const found = list.data.find((e) => e.id === deepLinkedId);
    if (found) {
      setSelection({ employee: found, draft: employeeData(found) });
      setFormKey((k) => k + 1);
      if (deepLinkedTab === "schedule") setDetailTab("schedule");
      else if (deepLinkedTab === "restrictions") setDetailTab("restrictions");
      else if (deepLinkedTab === "eligibility") setDetailTab("eligibility");
    } else {
      setFeedback({
        failed: true,
        stale: false,
        message:
          "The linked employee isn’t in this list. Check the status filter or select another employee.",
      });
    }
  }
  // Role matrix saves land in the list; an unedited profile follows them.
  const openEmployee = selection?.employee;
  const latestOpen =
    openEmployee && !dirty
      ? list.data?.find((e) => e.id === openEmployee.id)
      : undefined;
  if (openEmployee && latestOpen && latestOpen.revision > openEmployee.revision)
    setSelection({ employee: latestOpen, draft: employeeData(latestOpen) });

  const availableTabs: readonly EmployeeTab[] = selection?.employee
    ? ["profile", "eligibility", "restrictions", "schedule"]
    : ["profile", "eligibility"];
  function switchTab(tab: EmployeeTab) {
    if (tab !== detailTab) restrictions.change(() => setDetailTab(tab));
  }
  const onTabKeyDown = useTablistKeys(availableTabs, detailTab, switchTab);
  const tabsId = useId();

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
    if (dirty) {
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
    if (dirty) {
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
    setDeepLinkedId(null);
    void read(async () => {
      const defaults = readCommandResult(
        await getEmploymentDefaults("full_time"),
      );
      open(null, newEmployee(defaults));
    });
  }
  function addEmployee() {
    if (dirty) {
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
      else mutationFeedback(result, undefined, setFeedback, "");
    });
  }
  function save(data: EmployeeData) {
    const employee = selection?.employee ?? null;
    void run(
      () => (employee ? updateEmployee(employee, data) : createEmployee(data)),
      {
        success: afterSaveRef.current ? null : "Employee saved.",
        onSuccess: (saved) => {
          const next = afterSaveRef.current;
          afterSaveRef.current = null;
          if (next) {
            list.reload();
            if (next.kind === "close") closeImmediate();
            else if (next.kind === "new") {
              setSelection({ employee: saved, draft: employeeData(saved) });
              setFormDirty(false);
              addEmployeeImmediate();
            } else if (next.kind === "link") next.proceed();
            else open(next.employee, employeeData(next.employee));
            return;
          }
          show(saved);
          focusAfterRender(() => heading.current, true);
        },
        onFailure: () => {
          afterSaveRef.current = null;
          blocker.reset?.();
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
      else mutationFeedback(result, undefined, setFeedback, "");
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

  const selectedEmployeeId =
    detailTab === "schedule" ? selection?.employee?.id : null;
  const assigned = useCommandQuery(
    selectedEmployeeId && schedule
      ? JSON.stringify([schedule.id, schedule.revision, selectedEmployeeId])
      : null,
    () => listEmployeeAssignments(schedule!, selectedEmployeeId!),
  );
  const heroMinimum =
    selection?.employee && schedule
      ? minimumForSchedule(selection.employee, schedule)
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
          <div className="segmented" role="group" aria-label="Employees view">
            <button
              type="button"
              aria-pressed={viewMode === "profiles"}
              onClick={() => setViewMode("profiles")}
            >
              Profiles
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "matrix"}
              disabled={busy}
              onClick={() => {
                if (dirty) {
                  setPendingSwitch({
                    kind: "link",
                    proceed: () => {
                      setSelection(null);
                      setFormDirty(false);
                      setViewMode("matrix");
                    },
                  });
                  return;
                }
                setViewMode("matrix");
              }}
            >
              Role matrix
            </button>
          </div>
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
            onClick={() => {
              setViewMode("profiles");
              addEmployee();
            }}
          >
            Add employee
          </button>
        </div>
      </header>
      {importing && (
        <RosterImport
          onClose={() => setImporting(false)}
          onSaved={(n) => {
            setDeepLinkedId(null);
            setImported(n);
            setImporting(false);
            setSearch("");
            setFilter("current");
            setEmploymentType("all");
            list.reload();
          }}
        />
      )}
      {importedNotice && (
        <div className="notice notice-success">
          {importedNotice}{" "}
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
        <label className="toolbar-grow">
          Search names
          <input
            type="search"
            maxLength={240}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {viewMode === "profiles" && (
          <RecordFilterSelect
            label="Status"
            value={filter}
            onChange={(next) => {
              setDeepLinkedId(null);
              setFilter(next);
            }}
          />
        )}
        {((viewMode === "profiles" && filter !== "current") ||
          employmentType !== "all" ||
          facet !== "all" ||
          search.trim() !== "") && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => {
              setDeepLinkedId(null);
              setFilter("current");
              setEmploymentType("all");
              setFacet("all");
              setSearch("");
            }}
          >
            Reset filters
          </button>
        )}
      </div>
      {showRoster && (
        <div
          className="pill-row"
          role="group"
          aria-label="Filter employees by type and capability"
          style={{ marginBottom: 12 }}
        >
          <button
            type="button"
            className="pill"
            aria-pressed={employmentType === "all" && facet === "all"}
            onClick={() => {
              setEmploymentType("all");
              setFacet("all");
            }}
          >
            {viewMode === "matrix" ? "All active" : "All"} ({roster.total})
          </button>
          <button
            type="button"
            className="pill"
            aria-pressed={employmentType === "full_time"}
            onClick={() =>
              setEmploymentType((cur) =>
                cur === "full_time" ? "all" : "full_time",
              )
            }
          >
            {employmentLabels.full_time} ({roster.full_time})
          </button>
          <button
            type="button"
            className="pill"
            aria-pressed={employmentType === "part_time"}
            onClick={() =>
              setEmploymentType((cur) =>
                cur === "part_time" ? "all" : "part_time",
              )
            }
          >
            {employmentLabels.part_time} ({roster.part_time})
          </button>
          <button
            type="button"
            className="pill"
            aria-pressed={employmentType === "prn"}
            onClick={() =>
              setEmploymentType((cur) => (cur === "prn" ? "all" : "prn"))
            }
          >
            {employmentLabels.prn} ({roster.prn})
          </button>
          <button
            type="button"
            className="pill"
            aria-pressed={facet === "night"}
            onClick={() =>
              setFacet((cur) => (cur === "night" ? "all" : "night"))
            }
          >
            Night-eligible ({roster.night})
          </button>
          <button
            type="button"
            className="pill"
            aria-pressed={facet === "weekend"}
            onClick={() =>
              setFacet((cur) => (cur === "weekend" ? "all" : "weekend"))
            }
          >
            Weekends ({roster.weekend})
          </button>
          {roster.explicit > 0 && (
            <button
              type="button"
              className="pill"
              aria-pressed={facet === "explicit"}
              onClick={() =>
                setFacet((cur) => (cur === "explicit" ? "all" : "explicit"))
              }
            >
              Explicit avail. ({roster.explicit})
            </button>
          )}
        </div>
      )}
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        errorsOnly={selection !== null}
        onReload={reloadSelected}
        reloadLabel="Reload latest employee and discard edits"
      />
      {viewMode === "matrix" ? (
        <RoleMatrix
          employees={visible}
          label={label}
          onSelectEmployee={(emp) => {
            // Keep the chosen employee in the profile list it returns to.
            setFilter(listFilter);
            setViewMode("profiles");
            choose(emp);
          }}
          onEmployeesChanged={list.reload}
          reloading={list.loading}
        />
      ) : (
        <div className="split">
          <div className="split-list">
            {list.error ? (
              <div className="emp-list-state">
                <LoadError message={list.error} onRetry={list.reload} />
              </div>
            ) : list.data === null || list.stale ? (
              <div className="emp-list-state">
                <p role="status" className="status-line">
                  Loading employees…
                </p>
              </div>
            ) : visible.length === 0 ? (
              <div className="emp-list-state">
                <p className="muted">No employees match these filters.</p>
              </div>
            ) : (
              <>
                <p className="split-list-header">
                  <span>
                    <span className="display">{visible.length}</span>{" "}
                    {visible.length === 1 ? "employee" : "employees"}
                  </span>
                </p>
                {schedule && minutes && (
                  <p
                    className="field-help"
                    style={{ padding: "0 14px 8px", margin: 0 }}
                  >
                    Hours on{" "}
                    {dashboard.data?.current.kind === "current"
                      ? "current schedule"
                      : "most recent schedule"}{" "}
                    · {schedule.name} ({schedule.status})
                  </p>
                )}
                <ul
                  ref={listRef}
                  className="record-list"
                  aria-label="Employees"
                  aria-busy={list.loading}
                >
                  {visible.map((employee) => {
                    const selected = selection?.employee?.id === employee.id;
                    const caps = capMicroSummary(employee);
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
                            <span className="emp-list-name">
                              {label(employee.id, employee.display_name)}
                            </span>
                            {selected && dirty && <UnsavedIndicator />}
                            <RecordStatusTag record={employee} />
                            {schedule && minutes && (
                              <span
                                className="tag employee-hours"
                                title={schedule.name + " scheduled hours"}
                              >
                                {formatHours(minutes[employee.id] ?? 0)}
                              </span>
                            )}
                          </span>
                          <span className="record-meta">
                            {employmentLabels[employee.employment_type]}
                            {employee.holiday_group !== "none" &&
                              ` · Group ${employee.holiday_group.toUpperCase()}`}{" "}
                            · <MinimumPhrase rule={employee} />
                            {caps && (
                              <span className="emp-list-caps"> · {caps}</span>
                            )}
                            {employee.requires_explicit_availability && (
                              <span className="emp-list-avail">
                                {" "}
                                · Avail req
                              </span>
                            )}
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
                {selection.employee ? (
                  <div className="emp-hero-card">
                    <div className="emp-hero-top">
                      <div className="emp-hero-id">
                        <span className="emp-hero-avatar" aria-hidden="true">
                          {staffInitials(
                            label(
                              selection.employee.id,
                              selection.employee.display_name,
                            ),
                          )}
                        </span>
                        <div className="emp-hero-titles">
                          <div className="emp-hero-name-row">
                            <h2 ref={heading} tabIndex={-1}>
                              {label(
                                selection.employee.id,
                                selection.employee.display_name,
                              )}
                            </h2>
                            <span className="tag tag-ok">
                              {
                                employmentLabels[
                                  selection.employee.employment_type
                                ]
                              }
                            </span>
                            {selection.employee.holiday_group !== "none" && (
                              <span className="tag">
                                Group{" "}
                                {selection.employee.holiday_group.toUpperCase()}
                              </span>
                            )}
                            <RecordStatusTag record={selection.employee} />
                          </div>
                          <p className="emp-hero-sub">
                            <MinimumPhrase rule={selection.employee} />
                            {selection.employee.weekend_rotation_pattern ===
                            "every_other_weekend"
                              ? " · Every other weekend"
                              : ""}
                            {selection.employee.requires_explicit_availability
                              ? " · Requires explicit availability"
                              : ""}
                          </p>
                        </div>
                      </div>
                      <div className="emp-hero-right">
                        {schedule && minutes && (
                          <div
                            className="emp-hero-load"
                            title={`Scheduled hours on ${schedule.name}`}
                          >
                            <div className="emp-hero-load-row">
                              <span>{schedule.name}</span>
                              <strong>
                                {formatHours(
                                  minutes[selection.employee.id] ?? 0,
                                )}
                              </strong>
                            </div>
                            {heroMinimum !== null && (
                              <div
                                className="emp-hero-load-track"
                                aria-hidden="true"
                              >
                                <span
                                  className="emp-hero-load-fill"
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      Math.round(
                                        ((minutes[selection.employee.id] ?? 0) /
                                          heroMinimum) *
                                          100,
                                      ),
                                    )}%`,
                                  }}
                                />
                              </div>
                            )}
                          </div>
                        )}
                        <div className="cluster">
                          {detailTab === "restrictions" ||
                          detailTab === "schedule" ? (
                            formDirty ? (
                              <>
                                <SaveStatusPill dirty feedback={feedback} />
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => switchTab("profile")}
                                >
                                  Review edits
                                </button>
                              </>
                            ) : (
                              <span className="tag tag-muted">
                                Saves per section
                              </span>
                            )
                          ) : (
                            <SaveStatusPill dirty={dirty} feedback={feedback} />
                          )}
                          <button
                            type="button"
                            className="btn btn-sm btn-quiet"
                            disabled={busy}
                            onClick={close}
                          >
                            Close
                          </button>
                        </div>
                      </div>
                    </div>
                    <div
                      className="emp-rhythm-strip is-inline"
                      aria-label="Capability summary"
                    >
                      <span
                        className={`emp-cap-chip${selection.employee.can_work_day_shift ? " is-on" : ""}`}
                      >
                        Day
                      </span>
                      <span
                        className={`emp-cap-chip${selection.employee.can_work_evening_shift ? " is-on" : ""}`}
                      >
                        Eve
                      </span>
                      <span
                        className={`emp-cap-chip${selection.employee.can_work_night_shift ? " is-on" : ""}`}
                      >
                        Night
                      </span>
                      <span className="emp-cap-sep" aria-hidden="true" />
                      <span
                        className={`emp-cap-chip${selection.employee.can_work_weekdays ? " is-on" : ""}`}
                      >
                        Wkdy
                      </span>
                      <span
                        className={`emp-cap-chip${selection.employee.can_work_weekends ? " is-on" : ""}`}
                      >
                        Wknd
                      </span>
                      <span
                        className={`emp-cap-chip${selection.employee.can_work_holidays ? " is-on" : ""}`}
                      >
                        Hol
                      </span>
                      {selection.employee.can_work_ortho_or && (
                        <span className="emp-cap-chip is-on">OR</span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="detail-header">
                    <div>
                      <h2 ref={heading} tabIndex={-1}>
                        New employee
                      </h2>
                    </div>
                    <div className="cluster">
                      <SaveStatusPill dirty={dirty} feedback={feedback} />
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
                )}
                <div
                  className="tabs"
                  role="tablist"
                  aria-label="Employee sections"
                  onKeyDown={onTabKeyDown}
                >
                  <button
                    type="button"
                    className="tab"
                    {...tabProps(detailTab === "profile", `${tabsId}-profile`)}
                    onClick={() => switchTab("profile")}
                  >
                    Profile &amp; hours
                  </button>
                  <button
                    type="button"
                    className="tab"
                    {...tabProps(
                      detailTab === "eligibility",
                      `${tabsId}-eligibility`,
                    )}
                    onClick={() => switchTab("eligibility")}
                  >
                    Eligibility &amp; rotation
                  </button>
                  {selection.employee && (
                    <button
                      type="button"
                      className="tab"
                      {...tabProps(
                        detailTab === "restrictions",
                        `${tabsId}-restrictions`,
                      )}
                      onClick={() => switchTab("restrictions")}
                    >
                      Restrictions
                    </button>
                  )}
                  {selection.employee && (
                    <button
                      type="button"
                      className="tab"
                      {...tabProps(
                        detailTab === "schedule",
                        `${tabsId}-schedule`,
                      )}
                      onClick={() => switchTab("schedule")}
                    >
                      Schedule &amp; time off
                    </button>
                  )}
                </div>
                <div
                  className="tab-panel"
                  {...panelProps(`${tabsId}-${detailTab}`)}
                >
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
                        if (selection.employee)
                          previewDelete(selection.employee);
                      }}
                      onReset={() => {
                        if (selection.employee)
                          previewReset(selection.employee);
                      }}
                    />
                  </div>
                  {detailTab === "schedule" && selection.employee && (
                    <EmployeeSchedule
                      employeeId={selection.employee.id}
                      schedule={schedule}
                      minutes={minutes?.[selection.employee.id] ?? 0}
                      shifts={assigned.stale ? [] : (assigned.data ?? [])}
                      loading={dashboard.loading || assigned.loading}
                      error={dashboard.error || assigned.error}
                      onRetry={() => {
                        dashboard.reload();
                        assigned.reload();
                      }}
                    >
                      <SetScheduleSection
                        key={formKey}
                        employee={selection.employee}
                        edits={restrictions}
                      />
                    </EmployeeSchedule>
                  )}
                  {detailTab === "restrictions" && selection.employee && (
                    <EmployeeRestrictions
                      edits={restrictions}
                      key={formKey}
                      employee={selection.employee}
                    />
                  )}
                </div>
              </>
            ) : (
              <div className="emp-roster-overview">
                <div className="emp-overview-head">
                  <h2>Department roster summary</h2>
                  <p className="muted">
                    Select a staff member from the list to edit their profile,
                    or open the department role matrix to audit capabilities and
                    position restrictions in bulk.
                  </p>
                </div>
                {list.data && list.data.length > 0 && (
                  <>
                    {showRoster && (
                      <div className="emp-kpi-grid">
                        <div className="emp-kpi-card">
                          <span className="emp-kpi-label">
                            {filter === "inactive"
                              ? "Inactive staff"
                              : filter === "archived"
                                ? "Archived staff"
                                : "Roster total"}
                          </span>
                          <strong className="emp-kpi-val display">
                            {roster.total}
                          </strong>
                          <span className="fine-print">
                            {roster.full_time} FT · {roster.part_time} PT ·{" "}
                            {roster.prn} PRN
                          </span>
                        </div>
                        <div className="emp-kpi-card">
                          <span className="emp-kpi-label">Night-eligible</span>
                          <strong className="emp-kpi-val display">
                            {roster.night}
                          </strong>
                          <span className="fine-print">
                            {roster.weekend} weekend-eligible
                          </span>
                        </div>
                        <div className="emp-kpi-card">
                          <span className="emp-kpi-label">
                            Explicit availability
                          </span>
                          <strong className="emp-kpi-val display">
                            {roster.explicit}
                          </strong>
                          <span className="fine-print">
                            Require entered dates before scheduling
                          </span>
                        </div>
                      </div>
                    )}
                    <div className="cluster" style={{ gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => setViewMode("matrix")}
                      >
                        Open role matrix →
                      </button>
                      {visible[0] && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => choose(visible[0]!)}
                        >
                          Edit {label(visible[0].id, visible[0].display_name)}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {confirmation?.kind === "archive" && (
        <Confirmation
          title={`Archive ${label(confirmation.employee.id, confirmation.employee.display_name)}?`}
          confirmLabel="Archive"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={() => archive(confirmation.employee)}
          onCancel={() => setConfirmation(null)}
        >
          {formDirty && (
            <p>Archiving will discard unsaved changes to this employee.</p>
          )}
          <p>
            {confirmation.employee.display_name} won&rsquo;t be available for
            new schedules. Archiving can&rsquo;t be undone. Past schedules keep
            their copy.
          </p>
        </Confirmation>
      )}
      {confirmation?.kind === "delete" && (
        <Confirmation
          title={`Delete ${label(confirmation.employee.id, confirmation.preview.display_name)}?`}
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
      {restrictions.pending && (
        <DirtySwitchDialog
          subject={`this ${inlineDraft}`}
          onCancel={restrictions.cancel}
          onDiscard={restrictions.discard}
        />
      )}
      {pendingSwitch && (
        <DirtySwitchDialog
          subject={
            pendingSwitch.kind === "link"
              ? pendingDrafts()
              : restrictions.dirty
                ? formDirty
                  ? `this employee and ${inlineDraft}`
                  : `this ${inlineDraft}`
                : (selection?.employee?.display_name ?? "this new employee")
          }
          busy={busy}
          onSaveAndContinue={
            restrictions.dirty || importing
              ? undefined
              : () => {
                  const next = pendingSwitch;
                  setPendingSwitch(null);
                  afterSaveRef.current = next;
                  const started = saveActionRef.current?.() ?? false;
                  if (!started) {
                    afterSaveRef.current = null;
                    blocker.reset?.();
                  }
                }
          }
          onDiscard={() => {
            const next = pendingSwitch;
            setPendingSwitch(null);
            if (next.kind === "close") closeImmediate();
            else if (next.kind === "new") addEmployeeImmediate();
            else if (next.kind === "link") {
              setImporting(false);
              next.proceed();
            } else open(next.employee, employeeData(next.employee));
          }}
          onCancel={() => {
            setPendingSwitch(null);
            blocker.reset?.();
          }}
        />
      )}
    </section>
  );
}

function deletionSummary(preview: EmployeeDeletion): string {
  const parts = [
    [preview.availability_count, "availability entry", "availability entries"],
    [preview.pto_count, "time off entry", "time off entries"],
    [preview.restriction_count, "restriction", "restrictions"],
    [preview.set_schedule_count, "set schedule", "set schedules"],
  ] as const;
  const owned = parts
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => plural(count, one, many));
  const last = owned.pop();
  const list = owned.length ? `${owned.join(", ")} and ${last}` : last;
  return `${preview.display_name}${list ? ` and their ${list}` : ""} will be permanently deleted. This can’t be undone.`;
}
