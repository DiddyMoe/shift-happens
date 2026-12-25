import { useId, useMemo, useState } from "react";
import { Link } from "react-router";
import { ModalDialog } from "../components/ModalDialog";
import { useAnnouncement } from "../lib/announce";
import {
  exclusionLabels,
  warningLabels,
  type GenerationResult,
  type GenerationWarning,
  type RebuildResult,
} from "../lib/generation";
import { formatHours } from "../lib/duration";
import type { AppError } from "../lib/ipc";
import { parseLocalDate } from "../lib/localDate";
import { capitalize } from "../lib/text";
import { clockAt, dayTitle } from "../lib/handoffWeeks";

const limitLabels: Readonly<Record<string, string>> = {
  assignments: "Shifts",
  candidate_evaluations: "Staff checks",
  daily_totals: "Daily totals",
  diagnostics: "Problems found",
  employee_rows: "Staff records",
  evaluation_windows: "Rule checks",
  expanded_intervals: "Time blocks",
  planned_slots: "Shifts to fill",
  position_days: "Position days",
  resolved_holidays: "Holidays",
  schedule_days: "Schedule days",
  source_rows: "Source records",
};
const words = (key: string) => capitalize(key.replaceAll("_", " "));
/** The context key is a schedule date or, for a bad setting, its key. */
function keyDetail(key: string): string {
  return parseLocalDate(key).ok
    ? `Date: ${dayTitle(key)}`
    : `Setting: ${words(key)}`;
}
/** Why a draft could not be built, with the way to what has to change. */
export function FatalDetails({ error }: { error: AppError }) {
  const c = error.context;
  useAnnouncement(error.message, "assertive", error);
  return (
    <div className="notice notice-error">
      <p>{error.message}</p>
      {c.key && <p>{keyDetail(c.key)}</p>}
      {c.limit_kind && (
        <p>
          {limitLabels[c.limit_kind] ?? words(c.limit_kind)}:{" "}
          <span className="display">{c.observed_count}</span> found; limit{" "}
          <span className="display">{c.limit}</span>.
        </p>
      )}
      {c.dependency_ids && (
        <ul className="bullets">
          {c.dependency_ids.map((id, i) => (
            <li key={id}>{c.dependency_names?.[i] ?? id}</li>
          ))}
        </ul>
      )}
      {c.omitted_source_id_count ? (
        <p>
          <span className="display">{c.omitted_source_id_count}</span> more
          records not shown.
        </p>
      ) : null}
      {error.code === "two_week_anchor_required" ? (
        <Link className="btn btn-sm" to="/settings?tab=rules">
          Set the two-week pay period start in Rules
        </Link>
      ) : error.code === "holiday_collision" ? (
        <Link className="btn btn-sm" to="/holidays">
          Open Holidays
        </Link>
      ) : c.key && parseLocalDate(c.key).ok ? (
        <Link className="btn btn-sm" to={`/positions-coverage?date=${c.key}`}>
          Open Weekly needs
        </Link>
      ) : (
        <div className="cluster">
          <Link className="btn btn-sm" to="/positions-coverage">
            Open Weekly needs
          </Link>
          <Link className="btn btn-sm" to="/employees">
            Open People
          </Link>
          <Link className="btn btn-sm" to="/settings?tab=rules">
            Open Rules
          </Link>
        </div>
      )}
    </div>
  );
}
function WarningDetail({ warning }: { warning: GenerationWarning }) {
  const { slot, facts } = warning.context;
  const excessMinutes = facts?.excess_minutes;
  return (
    <li>
      <strong>{warningLabels[warning.code]}</strong>
      {slot && (
        <p>
          {dayTitle(slot.schedule_date)}, {clockAt(slot.actual_start)}–
          {clockAt(slot.actual_end)}, slot {slot.slot_index}
        </p>
      )}
      {typeof excessMinutes === "number" && (
        <p>
          Over by <span className="display">{formatHours(excessMinutes)}</span>{" "}
          paid.
        </p>
      )}
      {facts?.exclusion_counts &&
        typeof facts.exclusion_counts === "object" &&
        !Array.isArray(facts.exclusion_counts) && (
          <dl className="finding-facts">
            {Object.entries(facts.exclusion_counts).map(([code, count]) => (
              <div key={code} className="finding-fact-chip">
                <dt>{exclusionLabels[code] ?? code.replaceAll("_", " ")}</dt>
                <dd>
                  {typeof count === "number" ? count : JSON.stringify(count)}
                </dd>
              </div>
            ))}
          </dl>
        )}
    </li>
  );
}

type Built = Pick<
  GenerationResult | RebuildResult,
  "warnings" | "warning_counts" | "total_warning_count" | "details_truncated"
>;

const PAGE = 50;

/** What the build had to choose, and why some shifts stayed open. */
export function BuildNotes({
  built,
  issuesHref,
  onOpenIssues,
  onClose,
}: {
  built: Built;
  issuesHref: string;
  onOpenIssues?: (() => void) | undefined;
  onClose: () => void;
}) {
  const titleId = useId();
  const [page, setPage] = useState(0);
  const details = useMemo(
    () =>
      built.details_truncated
        ? built.warnings.filter(
            (w) => w.code !== "generation_warning_output_limit_exceeded",
          )
        : built.warnings,
    [built],
  );
  const reasons = useMemo(() => {
    const totals = new Map<string, number>();
    for (const { context } of details) {
      const counts = context.facts?.exclusion_counts;
      if (!counts || typeof counts !== "object" || Array.isArray(counts))
        continue;
      for (const [code, count] of Object.entries(counts))
        if (typeof count === "number" && count > 0)
          totals.set(code, (totals.get(code) ?? 0) + count);
    }
    return [...totals].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [details]);
  const pages = Math.ceil(details.length / PAGE);
  return (
    <ModalDialog aria-labelledby={titleId} busy={false} onClose={onClose}>
      <div className="dialog-head">
        <h2 id={titleId}>Notes from building</h2>
      </div>
      <p className="fine-print">
        These notes explain choices made while building the draft. The schedule
        check compares the schedule with your rules as they are now.
      </p>
      {built.details_truncated && (
        <p className="notice notice-warn">
          Details are available for {details.length.toLocaleString()} of{" "}
          {built.total_warning_count.toLocaleString()} notes. All shifts were
          saved. Open the schedule check to see the whole schedule.
        </p>
      )}
      <ul className="ruled-list draft-counts">
        {Object.entries(built.warning_counts).map(([code, count]) => (
          <li key={code}>
            <span>{warningLabels[code as keyof typeof warningLabels]}</span>{" "}
            <span className="display">{count}</span>
          </li>
        ))}
      </ul>
      {reasons.length > 0 && (
        <>
          <h3>Why people could not take a shift</h3>
          <ul className="ruled-list draft-counts">
            {reasons.map(([code, count]) => (
              <li key={code}>
                <span>
                  {exclusionLabels[code] ?? code.replaceAll("_", " ")}
                </span>{" "}
                <span className="display">{count}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <details className="draft-note-details">
        <summary>Shift by shift ({details.length})</summary>
        <ul className="finding-list is-warning">
          {details.slice(page * PAGE, (page + 1) * PAGE).map((warning) => (
            <WarningDetail key={warning.warning_id} warning={warning} />
          ))}
        </ul>
        {pages > 1 && (
          <div className="cluster draft-pager">
            <button
              type="button"
              className="btn btn-sm"
              aria-disabled={page === 0}
              onClick={() => setPage((at) => Math.max(0, at - 1))}
            >
              Previous
            </button>
            <span className="muted">
              Page {page + 1} of {pages}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              aria-disabled={page + 1 >= pages}
              onClick={() => setPage((at) => Math.min(pages - 1, at + 1))}
            >
              Next
            </button>
          </div>
        )}
      </details>
      <div className="dialog-actions">
        <Link className="btn" to={issuesHref} onClick={onOpenIssues}>
          Open the schedule check
        </Link>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Close
        </button>
      </div>
    </ModalDialog>
  );
}
