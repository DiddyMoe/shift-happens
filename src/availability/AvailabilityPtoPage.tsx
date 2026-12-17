import { useId, useMemo, useState } from "react";
import { staffLabels, staffSearchIndex } from "../lib/staffLabels";
import { Link, useSearchParams } from "react-router";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import type { AvailabilityType, EntryFilters } from "../lib/availabilityPto";
import { employmentLabels, listEmployees } from "../lib/employees";
import {
  calendarMonthRange,
  currentLocalCalendarMonth,
  localToday,
  moveDate,
} from "../lib/localDate";
import { isActive } from "../lib/records";
import { LoadError, RecordFilterSelect } from "../RecordControls";
import {
  AvailabilityTimeline,
  type TimelineDays,
} from "./AvailabilityTimeline";
import { EntryPanel } from "./EntryPanel";
import { useAnnouncement } from "../lib/announce";

const RANGE_ERROR = "“From” date must be on or before “To” date.";

export function AvailabilityPto() {
  const [searchParams, setSearchParams] = useSearchParams();
  const employeeId = searchParams.get("employee") || null;
  function chooseEmployee(id: string | null) {
    if (id === employeeId) return;
    const next = new URLSearchParams(searchParams);
    if (id) next.set("employee", id);
    else next.delete("employee");
    setSearchParams(next, { replace: true });
  }
  const employees = useCommandQuery("employees", () =>
    listEmployees("all", null, "", { omit_notes: true }),
  );
  // An employee saved elsewhere shows here with its current name and status.
  useOtherScreenChanges(employees.reload);
  const [mode, setMode] = useState<"timeline" | "list">("timeline");
  const [newType, setNewType] = useState<AvailabilityType>("available");
  const [newKind, setNewKind] = useState<"pto" | "availability">("pto");
  const [timelineStart, setTimelineStart] = useState<string | null>(null);
  const [horizon, setHorizon] = useState<TimelineDays>(14);
  const onTabKeyDown = useTablistKeys(
    ["availability", "pto"] as const,
    newKind,
    setNewKind,
  );
  const tabsId = useId();
  const [staffSearch, setStaffSearch] = useState("");
  const [activeOnly, setActiveOnly] = useState(true);
  const [criteria, setFilters] = useState<Omit<EntryFilters, "employee_id">>({
    filter: "current",
    start_date: null,
    end_date: null,
  });

  const filters = useMemo(
    () => ({ ...criteria, employee_id: employeeId }),
    [criteria, employeeId],
  );

  const list = useMemo(
    () => (employees.data ? staffLabels(employees.data).employees() : null),
    [employees.data],
  );
  const chosen =
    employeeId === null ? null : list?.find((e) => e.id === employeeId);
  // A list search narrows the picker, not the employee selected for review.
  // On the timeline a new search replaces that single-person view.
  const pinned = mode === "timeline" && filters.employee_id !== null;
  const query = pinned ? "" : staffSearch;
  const findStaff = useMemo(() => staffSearchIndex(list ?? []), [list]);
  const visibleStaff = useMemo(() => {
    if (pinned) return chosen ? [chosen] : [];
    const matches = findStaff(query);
    return activeOnly
      ? matches.filter((e) => e === chosen || isActive(e))
      : matches;
  }, [findStaff, query, activeOnly, pinned, chosen]);

  const dateRangeInvalid =
    filters.start_date !== null &&
    filters.end_date !== null &&
    filters.start_date > filters.end_date;
  useAnnouncement(dateRangeInvalid ? RANGE_ERROR : "");

  const allSelected = filters.employee_id === null;

  return (
    <section className="page" aria-labelledby="page-title">
      <header className="page-header">
        <div className="page-heading">
          <h1 id="page-title">Availability &amp; PTO</h1>
          <p className="page-lede">
            Track when staff can work, spot PTO overlaps, and approve or deny
            time off.
          </p>
        </div>
        <div className="page-actions">
          <div className="segmented" role="group" aria-label="View mode">
            <button
              type="button"
              aria-pressed={mode === "timeline"}
              onClick={() => setMode("timeline")}
            >
              Timeline
            </button>
            <button
              type="button"
              aria-pressed={mode === "list"}
              onClick={() => setMode("list")}
            >
              List
            </button>
          </div>
          <Link
            className="btn"
            to={
              chosen
                ? `/employees?employee=${encodeURIComponent(chosen.id)}${chosen.archived_at ? "&show=archived" : ""}`
                : "/employees"
            }
          >
            {chosen
              ? `${chosen.archived_at ? "View" : "Edit"} ${chosen.display_name} →`
              : "Manage employees"}
          </Link>
        </div>
      </header>

      {employees.error && (
        <LoadError message={employees.error} onRetry={employees.reload} />
      )}
      {list === null ? (
        !employees.error && (
          <p className="status-line" role="status">
            Loading employees…
          </p>
        )
      ) : (
        <>
          {list.length === 0 && (
            <div className="notice notice-warn">
              <p>Add an employee before entering availability or PTO.</p>
            </div>
          )}
          {mode === "timeline" ? (
            <AvailabilityTimeline
              start={timelineStart}
              setStartDate={setTimelineStart}
              horizon={horizon}
              setHorizon={setHorizon}
              newType={newType}
              setNewType={setNewType}
              setNewKind={setNewKind}
              employees={visibleStaff}
              allEmployees={list}
              selectedEmployeeId={filters.employee_id}
              selectedEmployeeName={chosen?.display_name ?? null}
              staffSearch={query}
              onStaffSearchChange={(value) => {
                setStaffSearch(value);
                if (pinned) chooseEmployee(null);
              }}
              activeOnly={activeOnly}
              onActiveOnlyChange={setActiveOnly}
              onClearSelectedEmployee={() => {
                setStaffSearch("");
                chooseEmployee(null);
              }}
            />
          ) : (
            <>
              <div
                className="toolbar"
                role="group"
                aria-label="Date and status filters"
              >
                <label>
                  From
                  <input
                    type="date"
                    min="0001-01-01"
                    max="9999-12-31"
                    value={filters.start_date ?? ""}
                    onChange={(e) => {
                      const nextStart = e.target.value || null;
                      setFilters((f) => ({
                        ...f,
                        start_date: nextStart,
                        end_date:
                          nextStart && f.end_date && f.end_date < nextStart
                            ? nextStart
                            : f.end_date,
                      }));
                    }}
                  />
                </label>
                <label>
                  To
                  <input
                    type="date"
                    min={filters.start_date ?? "0001-01-01"}
                    max="9999-12-31"
                    value={filters.end_date ?? ""}
                    onChange={(e) =>
                      setFilters((f) => ({
                        ...f,
                        end_date: e.target.value || null,
                      }))
                    }
                  />
                </label>
                <RecordFilterSelect
                  label="Status"
                  value={filters.filter}
                  onChange={(filter) => setFilters((f) => ({ ...f, filter }))}
                />
                <div
                  className="pill-row avail-date-presets"
                  role="group"
                  aria-label="Quick date filters"
                >
                  <button
                    type="button"
                    className="pill"
                    aria-pressed={
                      filters.start_date === localToday() &&
                      filters.end_date === null
                    }
                    onClick={() =>
                      setFilters((f) => ({
                        ...f,
                        start_date: localToday(),
                        end_date: null,
                      }))
                    }
                  >
                    Upcoming
                  </button>
                  <button
                    type="button"
                    className="pill"
                    onClick={() => {
                      const range = calendarMonthRange(
                        currentLocalCalendarMonth(),
                      );
                      if (range.ok) {
                        setFilters((f) => ({
                          ...f,
                          start_date: range.value.start_date,
                          end_date: range.value.end_date,
                        }));
                      }
                    }}
                  >
                    This month
                  </button>
                  <button
                    type="button"
                    className="pill"
                    onClick={() => {
                      const today = localToday();
                      setFilters((f) => ({
                        ...f,
                        start_date: today,
                        end_date: moveDate(today, 30) || null,
                      }));
                    }}
                  >
                    Next 30 days
                  </button>
                  {(filters.start_date || filters.end_date) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      onClick={() =>
                        setFilters((f) => ({
                          ...f,
                          start_date: null,
                          end_date: null,
                        }))
                      }
                    >
                      All dates
                    </button>
                  )}
                </div>
              </div>
              {dateRangeInvalid && (
                <p className="notice notice-warn">{RANGE_ERROR}</p>
              )}

              <div className="split">
                <div className="split-list">
                  <div className="avail-staff-filter">
                    <input
                      type="search"
                      placeholder="Search staff…"
                      aria-label="Search staff"
                      value={staffSearch}
                      onChange={(e) => setStaffSearch(e.target.value)}
                    />
                    <label className="avail-active-toggle">
                      <input
                        type="checkbox"
                        checked={activeOnly}
                        onChange={(e) => setActiveOnly(e.target.checked)}
                      />
                      <span>Active staff only</span>
                    </label>
                  </div>
                  <p className="split-list-header">
                    <span>
                      <span className="display">{visibleStaff.length}</span>{" "}
                      {visibleStaff.length === 1 ? "employee" : "employees"}
                    </span>
                  </p>
                  <ul className="record-list" aria-label="Show entries for">
                    <li>
                      <button
                        className={`record-item${allSelected ? " is-selected" : ""}`}
                        type="button"
                        aria-current={allSelected ? "true" : undefined}
                        onClick={() => chooseEmployee(null)}
                      >
                        <span className="record-title">All staff</span>
                        <span className="record-meta">
                          Entries across all employees
                        </span>
                      </button>
                    </li>
                    {visibleStaff.map((e) => {
                      const selected = filters.employee_id === e.id;
                      return (
                        <li key={e.id}>
                          <button
                            className={`record-item${selected ? " is-selected" : ""}`}
                            type="button"
                            aria-current={selected ? "true" : undefined}
                            onClick={() => chooseEmployee(e.id)}
                          >
                            <span className="record-title">
                              {e.display_name}
                              <RecordStatusTag record={e} />
                            </span>
                            <span className="record-meta">
                              {employmentLabels[e.employment_type]}
                              {e.requires_explicit_availability
                                ? " · needs availability"
                                : !e.can_work_weekdays &&
                                  " · needs weekday availability"}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <div className="split-detail">
                  <div className="detail-header">
                    <div>
                      <h2>
                        {chosen === null
                          ? "All staff"
                          : (chosen?.display_name ?? "Employee unavailable")}
                      </h2>
                    </div>
                    {chosen && <RecordStatusTag record={chosen} />}
                  </div>

                  <div
                    className="tabs"
                    role="tablist"
                    aria-label="Availability and PTO sections"
                    onKeyDown={onTabKeyDown}
                  >
                    <button
                      type="button"
                      className="tab"
                      {...tabProps(
                        newKind === "availability",
                        `${tabsId}-availability`,
                      )}
                      onClick={() => setNewKind("availability")}
                    >
                      Availability
                    </button>
                    <button
                      type="button"
                      className="tab"
                      {...tabProps(newKind === "pto", `${tabsId}-pto`)}
                      onClick={() => setNewKind("pto")}
                    >
                      Time off (PTO)
                    </button>
                  </div>

                  <div
                    className="tab-panel"
                    {...panelProps(`${tabsId}-${newKind}`)}
                  >
                    <EntryPanel
                      key={newKind}
                      kind={newKind}
                      newType={newType}
                      setNewType={setNewType}
                      employees={list}
                      defaultEmployeeId={
                        chosen?.id ??
                        (allSelected && visibleStaff.length === 1
                          ? (visibleStaff[0]?.id ?? "")
                          : "")
                      }
                      filters={filters}
                      dateRangeInvalid={dateRangeInvalid}
                    />
                  </div>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
