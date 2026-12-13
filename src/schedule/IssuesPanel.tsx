import { useState, type RefObject } from "react";
import { HowItWorks, LoadError } from "../RecordControls";
import { trapDialogFocus } from "../lib/dialogFocus";
import { factEntries } from "../lib/findings";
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

/**
 * The schedule's errors and warnings, rendered either inside the Docked Right
 * Inspector (`docked={true}`) or as a responsive modal `<dialog>` drawer.
 */
export function IssuesPanel({
  dialogRef,
  docked = false,
  result,
  status,
  error,
  checkedAt,
  employeeNames,
  onRun,
  onOpenAssignment,
  onClose,
}: {
  dialogRef?: RefObject<HTMLDialogElement | null> | undefined;
  docked?: boolean | undefined;
  result: ValidationResult | null;
  status: IssuesStatus;
  error: string;
  checkedAt: Date | null;
  /** Display names of the plan's employees, by id. */
  employeeNames: ReadonlyMap<string, string>;
  onRun: () => void;
  /** `returnTo` names the control to focus when the panel opens again. */
  onOpenAssignment: (returnTo: string, assignmentId: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"findings" | "rules">("findings");
  const [filterKind, setFilterKind] = useState<IssueFilterKind>("all");
  const [code, setCode] = useState("");
  const [employee, setEmployee] = useState("");

  const employeeIds = [
    ...new Set(
      result?.findings.flatMap((f) => (f.employee_id ? [f.employee_id] : [])) ??
        [],
    ),
  ].sort((a, b) =>
    (employeeNames.get(a) ?? a).localeCompare(employeeNames.get(b) ?? b),
  );
  const codes =
    result?.codes.filter((c) =>
      result.findings.some((f) => f.code === c.code),
    ) ?? [];
  if (result && code && !codes.some((c) => c.code === code)) setCode("");
  if (result && employee && !employeeIds.includes(employee)) setEmployee("");

  const filtered =
    result?.findings.filter((f) => {
      if (filterKind === "error" && f.severity !== "error") return false;
      if (filterKind === "open_shift" && f.code !== "open_shift") return false;
      if (
        filterKind === "rule_warning" &&
        (f.severity !== "warning" || f.code === "open_shift")
      ) {
        return false;
      }
      if (code && f.code !== code) return false;
      if (employee && f.employee_id !== employee) return false;
      return true;
    }) ?? [];

  const hasFilters = filterKind !== "all" || code !== "" || employee !== "";

  const groups = new Map<
    string,
    { severity: Severity; date: string | null; findings: Finding[] }
  >();
  for (const finding of filtered) {
    const key = `${finding.severity}/${finding.operational_date ?? ""}`;
    const group = groups.get(key) ?? {
      severity: finding.severity,
      date: finding.operational_date,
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

  const openShiftCount =
    result?.findings.filter((f) => f.code === "open_shift").length ?? 0;
  const nonOpenWarningCount = Math.max(
    0,
    (result?.warning_count ?? 0) - openShiftCount,
  );

  const inner = (
    <>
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
            onClick={() => (docked ? onClose() : dialogRef?.current?.close())}
          >
            Close
          </button>
        </div>
      </div>

      <div className="tabs iss-tabs" role="tablist" aria-label="Issues views">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "findings"}
          className="tab"
          onClick={() => setTab("findings")}
        >
          Findings{result ? ` (${result.findings.length})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "rules"}
          className="tab"
          onClick={() => setTab("rules")}
        >
          Rule guide{result ? ` (${result.codes.length})` : ""}
        </button>
      </div>

      <div className="sheet-body">
        {tab === "findings" && (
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
              <p className="status-line" role="status">
                Checking the schedule against your rules…
              </p>
            )}

            {result && (
              <>
                <div className="iss-summary" role="status">
                  <dl className="counts">
                    <div
                      className={result.error_count > 0 ? "iss-has-errors" : ""}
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
                  {!result.complete && (
                    <p className="notice notice-error">
                      The check could not finish, so finalizing is paused until
                      you recheck.
                    </p>
                  )}
                  {result.truncated && (
                    <p className="fine-print">
                      This list reached the display limit; totals reflect the
                      findings shown below.
                    </p>
                  )}
                </div>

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
                          onClick={() => setFilterKind(val)}
                        >
                          {label}
                        </button>
                      ))}
                      {hasFilters && (
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          onClick={() => {
                            setFilterKind("all");
                            setCode("");
                            setEmployee("");
                          }}
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    <div className="iss-filters">
                      <label>
                        Issue type
                        <select
                          value={code}
                          onChange={(e) => setCode(e.target.value)}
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
                            onChange={(e) => setEmployee(e.target.value)}
                          >
                            <option value="">All staff</option>
                            {employeeIds.map((id) => (
                              <option key={id} value={id}>
                                {employeeNames.get(id) ?? id}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                    {hasFilters && (
                      <p className="fine-print">
                        Showing {filtered.length} of {result.findings.length}{" "}
                        issues.
                      </p>
                    )}
                  </div>
                )}

                {result.complete && result.findings.length === 0 && (
                  <p className="notice notice-success">
                    No errors or warnings found. This schedule is ready to
                    finalize.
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
                      <div key={group.date ?? ""} className="iss-day">
                        <h4>
                          {group.date ? (
                            <span className="display">
                              {displayLocalDate(group.date)}
                            </span>
                          ) : (
                            "Schedule & settings"
                          )}
                        </h4>
                        <ul
                          className={`finding-list ${tone === "error" ? "is-blocker" : "is-warning"}`}
                        >
                          {group.findings.map((f) => (
                            <li key={f.id}>
                              <strong>{f.message}</strong>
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
                                </p>
                              )}
                              <details>
                                <summary>Details</summary>
                                <dl className="facts">
                                  <div>
                                    <dt>Rule</dt>
                                    <dd>{validationCodeLabel(f.code)}</dd>
                                  </div>
                                  {f.employee_id && (
                                    <div>
                                      <dt>Staff</dt>
                                      <dd>
                                        {employeeNames.get(f.employee_id) ??
                                          "Unknown employee"}
                                      </dd>
                                    </div>
                                  )}
                                  {factEntries(f.context).map(
                                    ([label, text]) => (
                                      <div key={label}>
                                        <dt>{label}</dt>
                                        <dd>{text}</dd>
                                      </div>
                                    ),
                                  )}
                                </dl>
                              </details>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </section>
                ))}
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
                Run a check to view every active rule code for this schedule.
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
