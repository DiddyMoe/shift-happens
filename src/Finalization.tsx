import { displayLocalDate } from "./lib/localDate";
import { displayLocalDateTime } from "./lib/localDateTime";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Confirmation } from "./RecordControls";
import { readCommandResult, unreachableResult } from "./lib/ipc";
import { errorText } from "./lib/recordFeedback";
import type { Schedule } from "./lib/schedules";
import { factEntries } from "./lib/findings";
import {
  finalizeSchedule,
  validateSchedule,
  type FinalizationOutcome,
  type Finding,
  type ValidationResult,
} from "./lib/validation";

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

function Findings({ findings }: { findings: readonly Finding[] }) {
  return (
    <ul className="finding-list">
      {findings.map((finding) => (
        <li
          key={finding.id}
          className={
            finding.severity === "error" ? "is-error" : "is-warning-item"
          }
        >
          <strong>
            {finding.code === "open_shift" ? "Open shift" : finding.message}
          </strong>
          {finding.operational_date && (
            <p className="display">
              {displayLocalDate(finding.operational_date)}
              {finding.actual_datetime
                ? `, ${displayLocalDateTime(finding.actual_datetime)}`
                : ""}
            </p>
          )}
          {factEntries(finding.context).length > 0 && (
            <details>
              <summary>Rule details</summary>
              <dl className="facts">
                {factEntries(finding.context).map(([label, text]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{text}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Single-step pre-validated Finalize for one schedule. Clicking Finalize checks
 * rules upfront so managers see either blocking errors immediately or a single
 * unified confirmation dialog with any warnings already listed.
 */
export function Finalization({
  schedule,
  disabled = false,
  onChanged,
  onShowIssues,
  onValidation,
  children,
}: {
  schedule: Schedule;
  disabled?: boolean;
  onChanged: (schedule: Schedule, historyUnavailable?: boolean) => void;
  /** Opens the plan's issues list, for example from a blocked attempt. */
  onShowIssues?: (() => void) | undefined;
  /** Receives the validation result that finalization checked. */
  onValidation?: ((result: ValidationResult) => void) | undefined;
  children: (finalizeButton: ReactNode) => ReactNode;
}) {
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const sequence = useRef(0);
  const [review, setReview] = useState<{
    schedule: Schedule;
    validation: ValidationResult | null;
    outcome: FinalizationOutcome | null;
  } | null>(null);
  const [blocked, setBlocked] = useState<ValidationResult | null>(null);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [celebrate, setCelebrate] = useState(false);

  useEffect(
    () => () => {
      sequence.current += 1;
    },
    [],
  );
  useEffect(() => {
    if (!celebrate) return;
    const timer = window.setTimeout(() => setCelebrate(false), 3500);
    return () => window.clearTimeout(timer);
  }, [celebrate]);

  async function beginFinalize() {
    if (inFlight.current || disabled) return;
    const captured = schedule;
    const serial = ++sequence.current;
    inFlight.current = true;
    setChecking(true);
    setMessage("");
    setFailed(false);
    setBlocked(null);
    try {
      const validation = readCommandResult(await validateSchedule(captured.id));
      if (sequence.current !== serial) return;
      onValidation?.(validation);
      if (!validation.complete || validation.error_count > 0) {
        setBlocked(validation);
        setFailed(true);
        setMessage(
          validation.error_count > 0
            ? `Resolve ${plural(validation.error_count, "blocking error", "blocking errors")} before finalizing.`
            : "Rule checks could not finish, so finalizing is paused.",
        );
        return;
      }
      setReview({ schedule: captured, validation, outcome: null });
    } catch (error) {
      if (sequence.current === serial) {
        setFailed(true);
        setMessage(errorText(error));
      }
    } finally {
      inFlight.current = false;
      if (sequence.current === serial) setChecking(false);
    }
  }

  async function submit() {
    if (!review || inFlight.current || disabled) return;
    const captured = review.schedule;
    const activeValidation =
      review.outcome?.validation ?? review.validation ?? null;
    const ids = activeValidation
      ? activeValidation.findings
          .filter((f) => f.severity === "warning")
          .map((f) => f.id)
      : null;
    const serial = ++sequence.current;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    setFailed(false);
    setBlocked(null);
    try {
      const result = await finalizeSchedule(
        captured.id,
        captured.revision,
        ids,
      );
      if (sequence.current !== serial) return;
      switch (result.status) {
        case "success": {
          const value = result.data;
          const validation = value.validation;
          const extra = result.warnings?.map((w) => w.message).join(" ") ?? "";
          setReview(null);
          setMessage(
            [
              validation?.warning_count
                ? `${captured.name} was finalized with ${plural(validation.warning_count, "warning", "warnings")}.`
                : `${captured.name} is now finalized and ready to share.`,
              extra,
            ]
              .filter(Boolean)
              .join(" "),
          );
          setCelebrate(
            validation !== null &&
              validation.error_count === 0 &&
              validation.warning_count === 0 &&
              validation.complete,
          );
          onChanged(
            value.schedule,
            result.warnings?.some(
              (warning) => warning.code === "history_unavailable",
            ) ?? false,
          );
          break;
        }
        case "no_change":
          setReview(null);
          setMessage(`${captured.name} is already finalized.`);
          onChanged(result.data.schedule);
          break;
        case "requires_confirmation":
          setReview({
            schedule: result.data.schedule,
            validation: result.data.validation,
            outcome: result.data,
          });
          if (result.data.validation) onValidation?.(result.data.validation);
          break;
        case "blocked":
          setReview(null);
          setFailed(true);
          setMessage(result.error.message);
          if (result.error.code === "finalization_blocked") {
            setBlocked(result.error.context.diagnostics as ValidationResult);
            onValidation?.(
              result.error.context.diagnostics as ValidationResult,
            );
          }
          break;
        case "stale_revision":
          setReview(null);
          setFailed(true);
          setMessage(
            `${result.error.message} Reload this schedule, then try again.`,
          );
          onChanged(captured);
          break;
        case "validation_error":
        case "failure":
          setReview(null);
          setFailed(true);
          setMessage(result.error.message);
          break;
        case "canceled":
          setReview(null);
          setMessage("Finalization canceled.");
          break;
        case "requires_overwrite":
          setReview(null);
          setFailed(true);
          setMessage(
            "Something unexpected happened while finalizing. Reload the app and try again.",
          );
          break;
        default:
          unreachableResult(result);
      }
    } catch (error) {
      if (sequence.current === serial) {
        setReview(null);
        setFailed(true);
        setMessage(errorText(error));
      }
    } finally {
      inFlight.current = false;
      if (sequence.current === serial) setBusy(false);
    }
  }

  const finalizeButton = schedule.status === "draft" &&
    !schedule.archived_at && (
      <button
        type="button"
        className="btn btn-primary"
        disabled={disabled || busy || checking || review !== null}
        onClick={() => void beginFinalize()}
      >
        {checking ? "Checking rules…" : "Finalize…"}
      </button>
    );

  const reviewValidation =
    review?.outcome?.validation ?? review?.validation ?? null;
  const reviewWarnings =
    reviewValidation?.findings.filter((f) => f.severity === "warning") ?? [];
  const reviewOpenCount =
    review?.outcome?.open_shift_count ??
    reviewWarnings.filter((f) => f.code === "open_shift").length;

  return (
    <div className="finalization-panel">
      {children(finalizeButton || null)}
      {message && !review && (
        <p
          className={`notice ${failed ? "notice-error" : "notice-success"}`}
          role={failed ? "alert" : "status"}
        >
          {message}
        </p>
      )}
      {celebrate && (
        <div className="celebration" aria-hidden="true">
          <span>✦</span>
          <span>✧</span>
          <span>✦</span>
          <span>✧</span>
          <span>✦</span>
        </div>
      )}
      {blocked && (
        <div className="finalize-blocked">
          <h3>Resolve these errors before finalizing</h3>
          <Findings
            findings={blocked.findings.filter((f) => f.severity === "error")}
          />
          {onShowIssues && (
            <p className="cluster">
              <button
                type="button"
                className="btn btn-sm"
                aria-haspopup="dialog"
                onClick={onShowIssues}
              >
                Open Issues drawer
              </button>
            </p>
          )}
        </div>
      )}
      {review && (
        <Confirmation
          title={
            reviewWarnings.length > 0
              ? "Review warnings and finalize?"
              : "Finalize this schedule?"
          }
          busy={busy}
          onConfirm={() => void submit()}
          onCancel={() => setReview(null)}
          confirmLabel={
            reviewWarnings.length > 0
              ? "Confirm & finalize"
              : "Finalize schedule"
          }
          busyLabel="Finalizing…"
        >
          <p>
            <strong>{review.schedule.name}</strong> (
            <span className="display">
              {displayLocalDate(review.schedule.start_date)} to{" "}
              {displayLocalDate(review.schedule.end_date)}
            </span>
            )
          </p>
          <p>
            Finalizing marks this schedule read-only for printing and sharing.
            You can reopen it as a draft anytime if staffing changes.
          </p>
          {reviewWarnings.length === 0 ? (
            <p className="notice notice-success">
              Rule check passed with 0 errors and 0 warnings.
            </p>
          ) : (
            <>
              <p>
                <strong>
                  {plural(reviewOpenCount, "open shift", "open shifts")},{" "}
                  {plural(
                    reviewWarnings.length,
                    "total warning",
                    "total warnings",
                  )}
                  .
                </strong>{" "}
                Confirming accepts the items below and finalizes the schedule.
              </p>
              <Findings findings={reviewWarnings} />
            </>
          )}
        </Confirmation>
      )}
    </div>
  );
}
