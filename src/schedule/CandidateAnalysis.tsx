import { useMemo } from "react";
import { LoadError } from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { editorFindingLabels } from "../lib/editorText";
import { factEntries } from "../lib/findings";
import { displayLocalDate, inclusiveEnd } from "../lib/localDate";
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

export function CandidateRest({
  id,
  row,
  rows,
  policy,
}: {
  id: string;
  row: Assignment;
  rows: readonly Assignment[];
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
        rows,
        prepareRestCalculation(row, policy),
      ),
    [id, row, rows, policy],
  );
  return (
    <div className={`cand-rest${short || overlap ? " is-short" : ""}`}>
      <p>
        <strong>Rest</strong> ·{" "}
        {before === null
          ? "No earlier shift"
          : before < 0
            ? "Earlier shift overlaps"
            : formatHours(before) + " before"}{" "}
        ·{" "}
        {after === null
          ? "No later shift"
          : after < 0
            ? "Later shift overlaps"
            : formatHours(after) + " after"}
      </p>
      {short && (
        <p>
          Below {formatHours(policy.minimumRestMinutes)} rest. Manual
          assignments allow override.
        </p>
      )}
      <p>
        {nights} night {nights === 1 ? "shift" : "shifts"} this workweek
      </p>
    </div>
  );
}

export function Findings({
  findings,
  tone,
}: {
  findings: readonly Finding[];
  tone: "blocker" | "warning";
}) {
  return (
    <ul className={`finding-list is-${tone}`}>
      {findings.map((f) => (
        <li key={f.warning_id}>
          <strong>{editorFindingLabels[f.code] ?? f.code}</strong>
          <details>
            <summary>Rule details</summary>
            <dl className="facts">
              {factEntries(f.context).map(([label, text]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
          </details>
        </li>
      ))}
    </ul>
  );
}

export function Minimum({
  value,
  source = false,
}: {
  value: Projection | null;
  source?: boolean;
}) {
  if (!value) return null;
  const amount = (n: number) =>
    value.metric === "paid_minutes" ? formatHours(n) : String(n);
  const end = inclusiveEnd(value.period_end_exclusive);
  return (
    <p className="field-help">
      <strong>
        {source ? "After removing this shift" : "Minimum target"}:
      </strong>{" "}
      {amount(value.after)} of{" "}
      {value.required === null ? "no minimum" : amount(value.required)}
      {value.metric === "paid_minutes" ? " paid" : " shifts"} (
      {displayLocalDate(value.period_start)}
      {end ? ` to ${end}` : ""}).
      {value.complete
        ? ` Remaining gap: ${amount(value.shortfall_before)} → ${amount(value.shortfall_after)}.`
        : " Partial period — minimum is not enforced."}
    </p>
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
  if (query.loading) return <p role="status">Loading rule details…</p>;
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
  return (
    <div className="analysis">
      <div className="sheet-metrics">
        <div className="sheet-metric">
          <span className="sheet-metric-label">This workweek</span>
          <span className="sheet-metric-val">
            {formatHours(value.weekly_paid_minutes)}
            {" ("}
            {formatHours(value.weekly_overtime_minutes)} OT total)
          </span>
        </div>
        <div className="sheet-metric">
          <span className="sheet-metric-label">Schedule total</span>
          <span className="sheet-metric-val">
            {formatHours(value.projected_paid_minutes)} ·{" "}
            {value.projected_assignment_count}{" "}
            {value.projected_assignment_count === 1 ? "shift" : "shifts"}
          </span>
        </div>
      </div>
      {value.workweek_start && (
        <p className="field-help">
          Workweek {displayLocalDate(value.workweek_start)}
          {weekEnd ? ` to ${weekEnd}` : ""} (
          {value.workweek_complete ? "full week" : "partial week"}).
        </p>
      )}
      {value.source_paid_minutes !== null && (
        <p className="field-help">
          Previous employee after removal:{" "}
          {formatHours(value.source_paid_minutes)} across{" "}
          {value.source_assignment_count}{" "}
          {value.source_assignment_count === 1 ? "shift" : "shifts"}.
        </p>
      )}
      <Minimum value={value.minimum} />
      <Minimum value={value.source_minimum} source />
      <p className="fine-print">
        Totals, overtime, and minimums count this schedule only.
      </p>
      {value.blockers.length > 0 && (
        <>
          <h3>Cannot assign</h3>
          <Findings findings={value.blockers} tone="blocker" />
        </>
      )}
      {value.warnings.length > 0 && (
        <>
          <h3>Warnings to confirm</h3>
          <Findings findings={value.warnings} tone="warning" />
        </>
      )}
    </div>
  );
}
