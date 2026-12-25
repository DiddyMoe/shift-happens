import { useId, useMemo, type Dispatch, type SetStateAction } from "react";
import { Link } from "react-router";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import { useAnnouncement } from "../lib/announce";
import type { AvailabilityType, EntryFilters } from "../lib/availabilityPto";
import { employmentLabels, type Employee } from "../lib/employees";
import {
  calendarMonthRange,
  currentLocalCalendarMonth,
  localToday,
  moveDate,
} from "../lib/localDate";
import { RecordFilterSelect } from "../RecordControls";
import { EntryPanel } from "./EntryPanel";

const RANGE_ERROR = "“From” date must be on or before “To” date.";

/** What the list shows. The page keeps it while the calendar is open. */
export interface ListChoices {
  readonly criteria: Omit<EntryFilters, "employee_id">;
  readonly kind: "pto" | "availability";
  readonly type: AvailabilityType;
}

/** Every entry on record, past and canceled ones too, in tables. */
export function EntryList({
  employees: list,
  chosen,
  employeeId,
  chooseEmployee,
  visibleStaff,
  staffSearch,
  setStaffSearch,
  activeOnly,
  setActiveOnly,
  choices: { criteria, kind: newKind, type: newType },
  setChoices,
}: {
  employees: readonly Employee[];
  /** Null for all staff, undefined when the employee isn't on file. */
  chosen: Employee | null | undefined;
  employeeId: string | null;
  chooseEmployee: (id: string | null) => void;
  visibleStaff: readonly Employee[];
  staffSearch: string;
  setStaffSearch: (value: string) => void;
  activeOnly: boolean;
  setActiveOnly: (value: boolean) => void;
  choices: ListChoices;
  setChoices: Dispatch<SetStateAction<ListChoices>>;
}) {
  const setFilters = (
    change: (criteria: ListChoices["criteria"]) => ListChoices["criteria"],
  ) =>
    setChoices((choices) => ({
      ...choices,
      criteria: change(choices.criteria),
    }));
  const setNewKind = (kind: ListChoices["kind"]) =>
    setChoices((choices) => ({ ...choices, kind }));
  const onTabKeyDown = useTablistKeys(
    ["availability", "pto"] as const,
    newKind,
    setNewKind,
  );
  const tabsId = useId();
  const filters = useMemo(
    () => ({ ...criteria, employee_id: employeeId }),
    [criteria, employeeId],
  );
  const dateRangeInvalid =
    filters.start_date !== null &&
    filters.end_date !== null &&
    filters.start_date > filters.end_date;
  useAnnouncement(dateRangeInvalid ? RANGE_ERROR : "");
  const allSelected = employeeId === null;
  const todayDate = localToday();
  const thisMonthRange = calendarMonthRange(currentLocalCalendarMonth());
  const next30End = moveDate(todayDate, 30) || null;
  const isThisMonth =
    thisMonthRange.ok &&
    filters.start_date === thisMonthRange.value.start_date &&
    filters.end_date === thisMonthRange.value.end_date;
  const isNext30 =
    filters.start_date === todayDate &&
    next30End !== null &&
    filters.end_date === next30End;

  return (
    <>
      <div
        className="toolbar avail-list-toolbar"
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
              filters.start_date === todayDate && filters.end_date === null
            }
            onClick={() =>
              setFilters((f) => ({
                ...f,
                start_date: todayDate,
                end_date: null,
              }))
            }
          >
            Upcoming
          </button>
          <button
            type="button"
            className="pill"
            aria-pressed={isThisMonth}
            onClick={() => {
              if (thisMonthRange.ok) {
                setFilters((f) => ({
                  ...f,
                  start_date: thisMonthRange.value.start_date,
                  end_date: thisMonthRange.value.end_date,
                }));
              }
            }}
          >
            This month
          </button>
          <button
            type="button"
            className="pill"
            aria-pressed={isNext30}
            onClick={() => {
              setFilters((f) => ({
                ...f,
                start_date: todayDate,
                end_date: next30End,
              }));
            }}
          >
            Next 30 days
          </button>
          {(filters.start_date || filters.end_date) && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={(event) => {
                // This button goes with the dates; the first preset stays.
                event.currentTarget.parentElement
                  ?.querySelector("button")
                  ?.focus();
                setFilters((f) => ({
                  ...f,
                  start_date: null,
                  end_date: null,
                }));
              }}
            >
              All dates
            </button>
          )}
        </div>
      </div>
      {dateRangeInvalid && <p className="notice notice-warn">{RANGE_ERROR}</p>}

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
            {chosen && (
              <>
                <RecordStatusTag record={chosen} />
                <Link
                  className="btn btn-sm btn-quiet"
                  to={`/employees?employee=${encodeURIComponent(chosen.id)}${chosen.archived_at ? "&show=archived" : ""}`}
                >
                  Open {chosen.display_name}
                </Link>
              </>
            )}
          </div>

          <div
            className="tabs"
            role="tablist"
            aria-label="Kinds of entries"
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
              Time off
            </button>
          </div>

          <div className="tab-panel" {...panelProps(`${tabsId}-${newKind}`)}>
            <EntryPanel
              key={newKind}
              kind={newKind}
              newType={newType}
              setNewType={(type) =>
                setChoices((choices) => ({ ...choices, type }))
              }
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
  );
}
