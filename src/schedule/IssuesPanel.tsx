import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import { useFindingPages } from "./useFindingPages";
import { Shortfalls } from "./Shortfalls";
import type { Assignment, Schedule } from "../lib/schedules";
import { useEffect, useId, useMemo, useState, type RefObject } from "react";
import { HowItWorks, LoadError } from "../RecordControls";
import { trapDialogFocus } from "../lib/dialogFocus";
import { positionWithSlot, type AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import { readCommandResult } from "../lib/ipc";
import { useAnnouncement } from "../lib/announce";
import { plural } from "../lib/text";
import { getCandidates, type Candidate } from "../lib/scheduleEditor";
import { FindingDetails } from "./FindingDetails";
import { displayLocalDate } from "../lib/localDate";
import { displayLocalDateTime } from "../lib/localDateTime";
import {
  validationCodeLabel,
  type Finding,
  type Severity,
  type ValidationResult,
} from "../lib/validation";
import type { IssuesStatus } from "./useIssues";

const clock = (value: Date) =>
  `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;

type IssueFilterKind = "all" | "error" | "rule_warning" | "open_shift";
type IssueGroupBy = "date" | "rule" | "staff";
const noNames = new Map<string, string>();

export interface IssueView {
  tab: "findings" | "minimums" | "rules";
  filterKind: IssueFilterKind;
  code: string;
  employee: string;
  page: number;
}

function QuickFixOpenShift({
  scheduleId,
  assignment,
  roster,
  onQuickAssign,
}: {
  scheduleId: string;
  assignment: Assignment;
  roster: AssignmentIndex;
  onQuickAssign: (assignment: Assignment, employeeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<readonly Candidate[] | null>(null);
  const [err, setErr] = useState("");

  async function load() {
    setOpen(true);
    if (options !== null) return;
    setLoading(true);
    setErr("");
    try {
      const data = readCommandResult(
        await getCandidates(scheduleId, assignment.id),
      );
      const ready = data.candidates
        .filter((c) => c.status === "eligible")
        .slice(0, 3);
      setOptions(ready);
    } catch {
      setErr("Could not load quick suggestions.");
    } finally {
      setLoading(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="btn btn-sm iss-quickfix-btn"
        onClick={() => void load()}
      >
        Quick fill ›
      </button>
    );
  }

  return (
    <div className="iss-quickfix">
      {loading && <span className="fine-print">Checking eligible staff…</span>}
      {err && <span className="fine-print">{err}</span>}
      {options && options.length === 0 && (
        <span className="fine-print">
          No warning-free staff — open shift to review warnings.
        </span>
      )}
      {options &&
        options.map((c) => {
          const before = Math.max(
            0,
            c.weekly_paid_minutes - c.added_paid_minutes,
          );
          const name = roster.label(c.employee_id, c.display_name);
          return (
            <button
              key={c.employee_id}
              type="button"
              className="btn btn-primary btn-sm iss-quickfix-btn"
              onClick={() => onQuickAssign(assignment, c.employee_id)}
            >
              Assign {name} ({formatHours(before)}→
              {formatHours(c.weekly_paid_minutes)})
            </button>
          );
        })}
    </div>
  );
}

/**
 * The schedule's errors and warnings, rendered either inside the Docked Right
 * Inspector (`docked={true}`) or as a responsive modal `<dialog>` drawer.
 */
export function IssuesPanel({
  schedule,
  roster,
  returnFocus,
  view,
  onViewChange,
  dialogRef,
  docked = false,
  result,
  status,
  error,
  checkedAt,
  onRun,
  onOpenAssignment,
  onQuickAssign,
  onClose,
}: {
  schedule: Schedule | null;
  roster: AssignmentIndex | undefined;
  returnFocus: string | null;
  view: IssueView;
  onViewChange: (view: IssueView) => void;
  dialogRef?: RefObject<HTMLDialogElement | null> | undefined;
  docked?: boolean | undefined;
  result: ValidationResult | null;
  status: IssuesStatus;
  error: string;
  checkedAt: Date | null;
  onRun: () => void;
  /** `returnTo` names the control to focus when the panel opens again. */
  onOpenAssignment: (
    returnTo: string,
    assignmentId: string,
    employeeId?: string,
  ) => void;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
  onClose: () => void;
}) {
  const employeeNames = roster?.employeeNames ?? noNames;
  const [groupBy, setGroupBy] = useState<IssueGroupBy>("date");
  const { tab, filterKind } = view;
  const setTab = (tab: IssueView["tab"]) => onViewChange({ ...view, tab });
  function filter(
    changes: Partial<Pick<IssueView, "filterKind" | "code" | "employee">>,
  ) {
    onViewChange({ ...view, ...changes, page: 0 });
  }

  const onTabKey = useTablistKeys(
    ["findings", "minimums", "rules"] as const,
    tab,
    setTab,
  );
  const tabsId = useId();
  const { matching, codes, shortfalls, openShiftCount } = useMemo(() => {
    const matching: Finding[] = [];
    const present = new Set<Finding["code"]>();
    const shortfalls: Finding[] = [];
    let openShiftCount = 0;
    for (const f of result?.findings ?? []) {
      if (f.code === "open_shift") openShiftCount++;
      const kind =
        f.code === "open_shift"
          ? "open_shift"
          : f.severity === "error"
            ? "error"
            : "rule_warning";
      if (filterKind === "all" || kind === filterKind) {
        matching.push(f);
        present.add(f.code);
      }
      if (f.employee_id) {
        if (
          f.code === "full_time_week_minimum_not_met" ||
          f.code === "part_time_two_week_minimum_not_met" ||
          f.code === "custom_employee_minimum_not_met"
        )
          shortfalls.push(f);
      }
    }
    const codes = result?.codes.filter((c) => present.has(c.code)) ?? [];
    return { matching, codes, shortfalls, openShiftCount };
  }, [result, filterKind]);
  const code =
    result && view.code && !codes.some((c) => c.code === view.code)
      ? ""
      : view.code;
  // Only offer compatible choices. Open shifts, for example, never
  // belong to the employee selected on a previous warning.
  const { byType, employeeIds } = useMemo(() => {
    const byType = code ? matching.filter((f) => f.code === code) : matching;
    const staff = new Set<string>();
    for (const f of byType) if (f.employee_id) staff.add(f.employee_id);
    const employeeIds = [...staff].sort((a, b) =>
      (employeeNames.get(a) ?? a).localeCompare(employeeNames.get(b) ?? b),
    );
    return { byType, employeeIds };
  }, [matching, code, employeeNames]);
  const employee =
    result && view.employee && !employeeIds.includes(view.employee)
      ? ""
      : view.employee;

  const filtered = useMemo(
    () =>
      tab !== "findings"
        ? []
        : employee
          ? byType.filter((f) => f.employee_id === employee)
          : byType,
    [tab, byType, employee],
  );
  const pages = useFindingPages(filtered, view.page, (page) =>
    onViewChange({ ...view, page }),
  );
  // A recheck can remove a filter choice or the last page. Preserve the
  // current selection while the result is pending.
  const page = result && tab === "findings" ? pages.page : view.page;
  useEffect(() => {
    if (code !== view.code || employee !== view.employee || page !== view.page)
      onViewChange({ ...view, code, employee, page });
  }, [view, code, employee, page, onViewChange]);

  const hasFilters = filterKind !== "all" || code !== "" || employee !== "";

  const groups = new Map<
    string,
    {
      key: string;
      severity: Severity;
      label: string;
      isDate: boolean;
      findings: Finding[];
    }
  >();
  for (const finding of pages.visible) {
    let bucketKey: string;
    let label: string;
    let isDate = false;
    if (groupBy === "rule") {
      bucketKey = finding.code;
      label = validationCodeLabel(finding.code);
    } else if (groupBy === "staff") {
      bucketKey = finding.employee_id ?? "__unassigned__";
      label = finding.employee_id
        ? (employeeNames.get(finding.employee_id) ?? "Unknown employee")
        : "Unassigned / Open shifts";
    } else {
      bucketKey = finding.operational_date ?? "";
      label = finding.operational_date
        ? displayLocalDate(finding.operational_date)
        : "Schedule & settings";
      isDate = Boolean(finding.operational_date);
    }
    const key = `${finding.severity}/${bucketKey}`;
    const group = groups.get(key) ?? {
      key,
      severity: finding.severity,
      label,
      isDate,
      findings: [],
    };
    group.findings.push(finding);
    groups.set(key, group);
  }
  const sections = (["error", "warning"] as const)
    .map((tone) => ({
      tone,
      groups: [...groups.values()].filter((g) => g.severity === tone),
    }))
    .filter((section) => section.groups.length > 0);

  const nonOpenWarningCount = Math.max(
    0,
    (result?.warning_count ?? 0) - openShiftCount,
  );
  // Each check's counts are announced once. "Checking…" is not: a check
  // follows every edit, and the edit announces itself.
  useAnnouncement(
    result
      ? `Rule check: ${plural(result.error_count, "error")}, ${plural(nonOpenWarningCount, "rule warning")}, ${plural(openShiftCount, "open shift")}.${
          result.complete
            ? ""
            : " The check could not finish, so finalizing is paused until you recheck."
        }`
      : null,
    "polite",
    result,
  );
  // Shared by the compact and full summaries.
  const summaryNotices = result && (
    <>
      {!result.complete && (
        <p className="notice notice-error">
          The check could not finish, so finalizing is paused until you recheck.
        </p>
      )}
      {result.truncated && (
        <p className="fine-print">This list reached the display limit.</p>
      )}
    </>
  );

  function openingLabel(finding: Finding) {
    if (finding.code !== "open_shift" || !finding.assignment_id) return null;
    const row = roster?.get(finding.assignment_id);
    if (!row?.open_shift) return null;
    return <p className="iss-when">{positionWithSlot(row)}</p>;
  }

  const filterFields = (
    <div className="iss-filters">
      <label>
        Issue type
        <select
          value={code}
          onChange={(e) => {
            filter({ code: e.target.value });
          }}
        >
          <option value="">All issue types</option>
          {codes.map((c) => (
            <option key={c.code} value={c.code}>
              {validationCodeLabel(c.code)}
            </option>
          ))}
        </select>
      </label>
      {employeeIds.length > 0 && (
        <label>
          Staff member
          <select
            value={employee}
            onChange={(e) => {
              filter({ employee: e.target.value });
            }}
          >
            <option value="">All staff</option>
            {employeeIds.map((id) => (
              <option key={id} value={id}>
                {employeeNames.get(id) ?? "Unknown employee"}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );

  const inner = (
    <>
      {!docked ? (
        <div className="sheet-header">
          <div>
            <h2 id="issues-title" tabIndex={-1}>
              Schedule issues
            </h2>
            <p className="iss-checked">
              {status === "checking"
                ? "Checking rules…"
                : checkedAt && result
                  ? `Last checked at ${clock(checkedAt)}`
                  : "Not checked yet"}
            </p>
          </div>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-sm"
              disabled={status === "checking"}
              onClick={onRun}
            >
              {status === "checking" ? "Checking…" : "Recheck"}
            </button>
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={() => dialogRef?.current?.close()}
            >
              Close
            </button>
          </div>
        </div>
      ) : (
        <h2 id="issues-title" tabIndex={-1} className="visually-hidden">
          Schedule issues
        </h2>
      )}

      <div
        className={`tabs iss-tabs${docked ? " is-docked-subtabs" : ""}`}
        role="tablist"
        aria-label="Issues views"
        onKeyDown={onTabKey}
      >
        <button
          type="button"
          {...tabProps(tab === "findings", `${tabsId}-findings`)}
          className="tab"
          onClick={() => setTab("findings")}
        >
          Findings{result ? ` (${result.findings.length})` : ""}
        </button>
        <button
          type="button"
          {...tabProps(tab === "minimums", `${tabsId}-minimums`)}
          className="tab"
          onClick={() => setTab("minimums")}
        >
          Minimums{result ? " (" + shortfalls.length + ")" : ""}
        </button>
        <button
          type="button"
          {...tabProps(tab === "rules", `${tabsId}-rules`)}
          className="tab"
          onClick={() => setTab("rules")}
        >
          Rule guide
        </button>
      </div>

      <div className="sheet-body" {...panelProps(`${tabsId}-${tab}`)}>
        {tab === "minimums" && status === "done" && result && (
          <Shortfalls
            shortfalls={shortfalls}
            schedule={schedule}
            assignments={roster?.openRows ?? []}
            returnFocus={returnFocus}
            result={result}
            employeeNames={employeeNames}
            onOpenAssignment={onOpenAssignment}
          />
        )}
        {(tab === "findings" || (tab === "minimums" && status !== "done")) && (
          <>
            {status === "failed" && (
              <LoadError message={error} onRetry={onRun} />
            )}
            {status === "idle" && (
              <div className="iss-idle">
                <p className="muted">
                  Large schedules (over 5,000 shifts) are checked on demand so
                  editing stays fast.
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={onRun}
                >
                  Check rules now
                </button>
              </div>
            )}
            {status === "checking" && (
              <p className="status-line">
                Checking the schedule against your rules…
              </p>
            )}

            {tab === "findings" && result && (
              <>
                {docked ? (
                  summaryNotices && (
                    <div className="iss-summary is-compact">
                      {summaryNotices}
                    </div>
                  )
                ) : (
                  <div className="iss-summary">
                    <dl className="counts">
                      <div
                        className={
                          result.error_count > 0 ? "iss-has-errors" : ""
                        }
                      >
                        <dt>{result.error_count === 1 ? "error" : "errors"}</dt>
                        <dd>{result.error_count}</dd>
                      </div>
                      <div
                        className={
                          nonOpenWarningCount > 0 ? "iss-has-warnings" : ""
                        }
                      >
                        <dt>
                          {nonOpenWarningCount === 1
                            ? "rule warning"
                            : "rule warnings"}
                        </dt>
                        <dd>{nonOpenWarningCount}</dd>
                      </div>
                      <div
                        className={openShiftCount > 0 ? "iss-has-warnings" : ""}
                      >
                        <dt>
                          {openShiftCount === 1 ? "open shift" : "open shifts"}
                        </dt>
                        <dd>{openShiftCount}</dd>
                      </div>
                    </dl>
                    <p className="fine-print">
                      {result.complete
                        ? "Counts cover the whole schedule."
                        : "Counts cover only the findings returned so far."}{" "}
                      The board flags individual shifts in the visible dates. A
                      finding can affect two shifts or a whole workweek.
                    </p>
                    {summaryNotices}
                  </div>
                )}

                {result.findings.length > 0 && (
                  <div className="iss-filter-block">
                    <div
                      className="pill-row"
                      role="group"
                      aria-label="Filter issues"
                    >
                      {(
                        [
                          ["all", `All (${result.findings.length})`],
                          ["error", `Errors (${result.error_count})`],
                          [
                            "rule_warning",
                            `Rule warnings (${nonOpenWarningCount})`,
                          ],
                          ["open_shift", `Open shifts (${openShiftCount})`],
                        ] as const
                      ).map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          className="pill"
                          aria-pressed={filterKind === val}
                          onClick={() => {
                            filter({ filterKind: val });
                          }}
                        >
                          {label}
                        </button>
                      ))}
                      {hasFilters && (
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          onClick={() => {
                            filter({
                              filterKind: "all",
                              code: "",
                              employee: "",
                            });
                          }}
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    <div className="iss-utility-row">
                      <label className="iss-group-select">
                        <span>Group</span>
                        <select
                          aria-label="Group issues by"
                          value={groupBy}
                          onChange={(e) =>
                            setGroupBy(
                              e.target.value as "date" | "rule" | "staff",
                            )
                          }
                        >
                          <option value="date">By date</option>
                          <option value="rule">By rule</option>
                          <option value="staff">By staff</option>
                        </select>
                      </label>
                      {docked && checkedAt && (
                        <span className="iss-checked-inline">
                          Checked {clock(checkedAt)}
                        </span>
                      )}
                    </div>

                    {docked ? (
                      <details
                        className="iss-more-filters"
                        open={code !== "" || employee !== ""}
                      >
                        <summary>
                          Filter by rule or staff
                          {(code !== "" || employee !== "") && " •"}
                        </summary>
                        {filterFields}
                      </details>
                    ) : (
                      filterFields
                    )}
                    {pages.top ??
                      (hasFilters && (
                        <p className="fine-print">
                          Showing {filtered.length} of {result.findings.length}{" "}
                          issues.
                        </p>
                      ))}
                  </div>
                )}

                {result.complete && result.findings.length === 0 && (
                  <p className="notice notice-success">
                    No errors or warnings found.
                    {schedule?.status === "draft" &&
                      !schedule.archived_at &&
                      " This schedule is ready to finalize."}
                  </p>
                )}
                {result.findings.length > 0 && filtered.length === 0 && (
                  <p className="status-line">No issues match these filters.</p>
                )}

                {sections.map(({ tone, groups: toneGroups }) => (
                  <section
                    key={tone}
                    className="iss-section"
                    aria-labelledby={`iss-${tone}-title`}
                  >
                    <h3 id={`iss-${tone}-title`}>
                      {tone === "error" ? "Blocking errors" : "Warnings"}
                    </h3>
                    {toneGroups.map((group) => (
                      <div key={group.key} className="iss-day">
                        <h4>
                          {group.isDate ? (
                            <span className="display">{group.label}</span>
                          ) : (
                            <>
                              {group.label}{" "}
                              <span className="muted">
                                ({group.findings.length})
                              </span>
                            </>
                          )}
                        </h4>
                        <ul
                          className={`finding-list ${tone === "error" ? "is-blocker" : "is-warning"}`}
                        >
                          {group.findings.map((f) => (
                            <li key={f.id}>
                              <strong>{f.message}</strong>
                              {openingLabel(f)}
                              {f.actual_datetime && (
                                <p className="display iss-when">
                                  {displayLocalDateTime(f.actual_datetime)}
                                </p>
                              )}
                              {(f.assignment_id ||
                                f.counterpart_assignment_id) && (
                                <p className="iss-links">
                                  {f.assignment_id && (
                                    <button
                                      type="button"
                                      className="btn-link"
                                      data-finding-id={f.id}
                                      onClick={() =>
                                        f.assignment_id &&
                                        onOpenAssignment(f.id, f.assignment_id)
                                      }
                                    >
                                      Open shift
                                    </button>
                                  )}
                                  {f.counterpart_assignment_id && (
                                    <button
                                      type="button"
                                      className="btn-link"
                                      data-finding-id={`${f.id}:related`}
                                      onClick={() =>
                                        f.counterpart_assignment_id &&
                                        onOpenAssignment(
                                          `${f.id}:related`,
                                          f.counterpart_assignment_id,
                                        )
                                      }
                                    >
                                      Open related shift
                                    </button>
                                  )}
                                  {f.assignment_id &&
                                    f.code === "open_shift" &&
                                    schedule &&
                                    schedule.status === "draft" &&
                                    !schedule.archived_at &&
                                    roster &&
                                    onQuickAssign &&
                                    (() => {
                                      const slot = roster.get(f.assignment_id);
                                      return slot &&
                                        slot.open_shift &&
                                        !slot.locked ? (
                                        <QuickFixOpenShift
                                          scheduleId={schedule.id}
                                          assignment={slot}
                                          roster={roster}
                                          onQuickAssign={onQuickAssign}
                                        />
                                      ) : null;
                                    })()}
                                </p>
                              )}
                              <FindingDetails finding={f} compact />
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </section>
                ))}
                {pages.bottom}
              </>
            )}
          </>
        )}

        {tab === "rules" && (
          <div className="stack">
            <p className="field-help">
              Errors must be resolved before finalizing. Warnings can be
              reviewed and confirmed when you finalize.
            </p>
            {result ? (
              <ul className="ruled-list">
                {result.codes.map((c) => (
                  <li key={c.code}>
                    <span
                      className={`tag ${c.severity === "error" ? "tag-danger" : "tag-warn"}`}
                    >
                      {c.severity === "error" ? "Error" : "Warning"}
                    </span>{" "}
                    <strong>{validationCodeLabel(c.code)}</strong>
                    <p className="iss-code-message">{c.message}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">
                Run a check to view every active rule for this schedule.
              </p>
            )}
            <HowItWorks label="How schedule checks work">
              <p>
                Rule checks never alter your saved schedule. Updating settings
                or employee rules refreshes these results automatically. Totals
                count only this schedule.
              </p>
              <p>
                Overlap, rest, recovery, and consecutive-day checks evaluate
                dates inside this schedule. Period minimums apply to complete
                periods; maximums and overtime flag whenever exceeded. Paid
                hours use scheduled clock time with no daylight-saving shift.
              </p>
            </HowItWorks>
          </div>
        )}
      </div>
    </>
  );

  if (docked) return inner;

  return (
    <dialog
      closedby="any"
      ref={dialogRef}
      className="sheet issues-sheet"
      aria-labelledby="issues-title"
      onKeyDown={trapDialogFocus}
      onClose={onClose}
    >
      {inner}
    </dialog>
  );
}
