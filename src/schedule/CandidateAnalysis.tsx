import { useMemo } from "react";
import { LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { shiftsForRest, type AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import { editorFindingLabel } from "../lib/editorText";
import { dayTitle } from "../lib/handoffWeeks";
import { inclusiveEnd } from "../lib/localDate";
import {
  getCandidates,
  type Analysis,
  type Candidate,
  type Candidates,
  type Finding,
  type Projection,
} from "../lib/scheduleEditor";
import {
  computeCandidateRestContext,
  prepareRestCalculation,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import type { Assignment } from "../lib/schedules";
import { FindingDetails } from "./FindingDetails";

export function CandidateRest({
  id,
  row,
  roster,
  policy,
}: {
  id: string;
  row: Assignment;
  roster: Pick<AssignmentIndex, "byPerson" | "beside">;
  policy: SchedulingPolicy;
}) {
  const {
    restBeforeMinutes: before,
    restAfterMinutes: after,
    workweekNightCount: nights,
    overlap,
    short,
  } = useMemo(
    () =>
      computeCandidateRestContext(
        id,
        shiftsForRest(roster, id),
        prepareRestCalculation(row, policy),
      ),
    [id, row, roster, policy],
  );
  return (
    <div className={`cand-rest${short || overlap ? " is-short" : ""}`}>
      <div className="cand-rest-row">
        <span className="cand-rest-label">Rest</span>
        <span className="cand-rest-seg">
          {before === null
            ? "Free before"
            : before < 0
              ? "Earlier overlap"
              : `${formatHours(before)} before`}
        </span>
        <span className="cand-rest-seg">
          {after === null
            ? "Free after"
            : after < 0
              ? "Later overlap"
              : `${formatHours(after)} after`}
        </span>
        <span className="cand-rest-nights">
          {nights} {nights === 1 ? "night" : "nights"} that week
        </span>
      </div>
      {short && (
        <p className="cand-rest-note">
          Less than the {formatHours(policy.minimumRestMinutes)} minimum rest.
          You can still assign it by hand.
        </p>
      )}
    </div>
  );
}

/**
 * A next step for the assignment-editor findings a manager can act on. Rest
 * is not listed because manual assignments are never checked for rest.
 */
function counterfactualHint(code: string): string | null {
  switch (code) {
    case "employee_assignment_overlap":
      return "What helps: Trade the overlapping shift to someone free, using Swap.";
    case "approved_pto_conflict":
      return "What helps: This employee has approved time off. Pick someone from Free staff (F).";
    case "night_capability_missing":
      return "What helps: In People, under Who can work what, turn on night shifts for this person, or swap with someone set up for nights.";
    case "position_restriction":
      return "What helps: In People, under Who can work what, check which positions this person can work, or assign someone who can work this position.";
    case "max_consecutive_workdays":
      return "What helps: Swap away one shift in their run of workdays to stay within the consecutive workday limit.";
    case "projected_overtime":
      return "What helps: Trade an earlier shift this week to someone without overtime.";
    default:
      return null;
  }
}

/** A finding's label. A swap is about two people, so with their names known,
 * the label says whose finding it is. */
function findingLabel(finding: Finding, names?: ReadonlyMap<string, string>) {
  const id = finding.context.employee_id;
  const name = typeof id === "string" && names?.get(id);
  const label = editorFindingLabel(finding.code);
  if (!name) return label;
  return finding.code === "source_employee_minimum_shortfall_worsened"
    ? `Removing this shift leaves ${name} further short of their minimum`
    : `${name}: ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

export function Findings({
  findings,
  tone,
  employeeNames,
}: {
  findings: readonly Finding[];
  tone: "blocker" | "warning";
  employeeNames?: ReadonlyMap<string, string> | undefined;
}) {
  return (
    <ul className={`finding-list is-${tone}`}>
      {findings.map((f) => {
        const hint = counterfactualHint(f.code);
        return (
          <li key={f.warning_id}>
            <div className="finding-item-head">
              <span
                className={`finding-tone-dot is-${tone}`}
                aria-hidden="true"
              />
              <strong>{findingLabel(f, employeeNames)}</strong>
            </div>
            <FindingDetails finding={f} />
            {hint && <p className="finding-hint">{hint}</p>}
          </li>
        );
      })}
    </ul>
  );
}

export function Minimum({
  value,
  source = false,
  employeeNames,
}: {
  value: Projection | null;
  source?: boolean;
  employeeNames?: ReadonlyMap<string, string> | undefined;
}) {
  if (!value) return null;
  const amount = (n: number) =>
    value.metric === "paid_minutes" ? formatHours(n) : String(n);
  const end = inclusiveEnd(value.period_end_exclusive);
  const required = value.required;
  const pct =
    required && required > 0
      ? Math.min(100, Math.round((value.after / required) * 100))
      : null;
  const met = value.complete && value.shortfall_after === 0;
  const name = employeeNames?.get(value.employee_id);
  return (
    <div className="cand-min-card">
      <div className="cand-min-head">
        <span className="cand-min-title">
          {name
            ? `Minimum target for ${name}`
            : source
              ? "Previous employee target"
              : "Minimum target"}
        </span>
        <span
          className={`cand-min-val${met ? " is-ok" : value.complete && value.shortfall_after > 0 ? " is-warn" : ""}`}
        >
          {amount(value.after)}
          {required !== null ? ` / ${amount(required)}` : ""}
          {value.metric === "paid_minutes" ? "" : " shifts"}
        </span>
      </div>
      {pct !== null && (
        <div className="cand-min-track" aria-hidden="true">
          <span
            className={`cand-min-fill${met ? " is-ok" : " is-warn"}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
      <p className="cand-min-sub">
        {dayTitle(value.period_start)}
        {end ? ` – ${dayTitle(end)}` : ""}
        {value.complete
          ? ` · Gap: ${amount(value.shortfall_before)} → ${amount(value.shortfall_after)}`
          : " · Partial period (not enforced)"}
      </p>
    </div>
  );
}

export function DeferredAnalysis({
  list,
  candidate,
  onReload,
}: {
  list: Candidates;
  candidate: Candidate;
  onReload: () => void;
}) {
  const { schedule_id, assignment_id, schedule_revision, assignment_revision } =
    list;
  const id = candidate.employee_id;
  const query = useCommandQuery(
    JSON.stringify([
      schedule_id,
      assignment_id,
      schedule_revision,
      assignment_revision,
      id,
    ]),
    () => getCandidates(schedule_id, assignment_id, id),
  );
  useAnnouncement(query.loading ? "Loading rule details…" : null);
  if (query.loading)
    return <p className="status-line">Loading rule details…</p>;
  if (query.error)
    return <LoadError message={query.error} onRetry={query.reload} />;
  const data = query.currentData;
  const full = data?.candidates[0];
  // PTO and restrictions can change independently of schedule revisions.
  const sameFindings = (a: readonly Finding[], b: readonly Finding[]) =>
    a.length === b.length &&
    a.every((f, i) => f.warning_id === b[i]?.warning_id);
  if (
    !full ||
    full.details_deferred ||
    full.employee_id !== id ||
    data?.schedule_id !== schedule_id ||
    data.assignment_id !== assignment_id ||
    data.schedule_revision !== schedule_revision ||
    data.assignment_revision !== assignment_revision ||
    !sameFindings(candidate.blockers, full.blockers) ||
    !sameFindings(candidate.warnings, full.warnings)
  ) {
    return (
      <LoadError
        message="The assignment or rules changed. Reload the schedule."
        onRetry={onReload}
      />
    );
  }
  return <AnalysisDetails value={full} />;
}

export function AnalysisDetails({ value }: { value: Analysis }) {
  const weekEnd = inclusiveEnd(value.workweek_end_exclusive);
  const hasOt = value.weekly_overtime_minutes > 0;
  return (
    <div className="analysis">
      <div className="kpi-strip cand-kpi-strip">
        <div className={`kpi-tile${hasOt ? " is-warn" : ""}`}>
          <span className="kpi-label">This workweek</span>
          <span className="kpi-value">
            {formatHours(value.weekly_paid_minutes)}
          </span>
          <span className="fine-print">
            {hasOt
              ? `${formatHours(value.weekly_overtime_minutes)} overtime`
              : "No overtime"}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Schedule total</span>
          <span className="kpi-value">
            {formatHours(value.projected_paid_minutes)}
          </span>
          <span className="fine-print">
            {value.projected_assignment_count}{" "}
            {value.projected_assignment_count === 1 ? "shift" : "shifts"}
          </span>
        </div>
      </div>
      <Minimum value={value.minimum} />
      <Minimum value={value.source_minimum} source />
      {value.source_paid_minutes !== null && (
        <p className="fine-print">
          Previous employee after removal:{" "}
          <strong>{formatHours(value.source_paid_minutes)}</strong> across{" "}
          {value.source_assignment_count}{" "}
          {value.source_assignment_count === 1 ? "shift" : "shifts"}.
        </p>
      )}
      <p className="fine-print">
        {value.workweek_start
          ? `Workweek ${dayTitle(value.workweek_start)}${weekEnd ? ` – ${dayTitle(weekEnd)}` : ""}${value.workweek_complete ? "" : ", only partly in this schedule"}. `
          : ""}
        Counts this schedule only.
      </p>
      {value.blockers.length > 0 && (
        <>
          <h4 className="cand-findings-heading">Why it can’t be assigned</h4>
          <Findings findings={value.blockers} tone="blocker" />
        </>
      )}
      {value.warnings.length > 0 && (
        <>
          <h4 className="cand-findings-heading">Warnings</h4>
          <Findings findings={value.warnings} tone="warning" />
        </>
      )}
    </div>
  );
}
