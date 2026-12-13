import { displayLocalDate } from "./lib/localDate";
import { displayLocalDateTime } from "./lib/localDateTime";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { trapDialogFocus } from "./lib/dialogFocus";
import { positionLabel, isOpen, boardShiftClock } from "./lib/board";
import { readCommandResult, unreachableResult } from "./lib/ipc";
import { errorText } from "./lib/recordFeedback";
import type { Assignment, Schedule } from "./lib/schedules";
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

function assignmentFor(f: Finding, rows: ReadonlyMap<string, Assignment>) {
  return (
    rows.get(f.assignment_id ?? "") ??
    rows.get(f.counterpart_assignment_id ?? "")
  );
}

function Findings({
  findings,
  rows,
  names,
  jump,
  busy,
}: {
  findings: readonly Finding[];
  rows: ReadonlyMap<string, Assignment>;
  names: ReadonlyMap<string, string>;
  jump: (id: string) => void;
  busy: boolean;
}) {
  return (
    <ul className="finding-list">
      {findings.map((f) => {
        const row = assignmentFor(f, rows);
        const date = f.operational_date ?? row?.schedule_date;
        const facts = factEntries(f.context);
        const name = names.get(
          f.employee_id ?? row?.assigned_employee_id ?? "",
        );
        const label = (
          <span>
            <strong>
              {f.severity === "error" ? "!" : "▲"}{" "}
              {f.code === "open_shift" ? "Open shift" : f.message}
            </strong>
            <small>
              {[
                date && displayLocalDate(date),
                row && positionLabel(row),
                name,
                row
                  ? boardShiftClock(row)
                  : f.actual_datetime &&
                    displayLocalDateTime(f.actual_datetime),
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </span>
        );
        return (
          <li
            key={f.id}
            className={f.severity === "error" ? "is-error" : "is-warning-item"}
          >
            {row ? (
              <button
                type="button"
                className="review-jump"
                disabled={busy}
                onClick={() => jump(row.id)}
              >
                {label}
                <span aria-hidden="true">›</span>
              </button>
            ) : (
              label
            )}
            {facts.length > 0 && (
              <details>
                <summary>Rule details</summary>
                <dl className="facts">
                  {facts.map(([key, text]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>{text}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
          </li>
        );
      })}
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
  assignments,
  employeeNames,
  onOpenAssignment,
  onOpenPrintPreview,
  onValidation,
  children,
}: {
  schedule: Schedule;
  disabled?: boolean;
  onChanged: (schedule: Schedule, historyUnavailable?: boolean) => void;
  assignments: readonly Assignment[];
  employeeNames: ReadonlyMap<string, string>;
  onOpenAssignment: (id: string) => void;
  onOpenPrintPreview: () => void;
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
  const [acknowledged, setAcknowledged] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = dialog.current;
    if (!review || !modal) return;
    modal.showModal();
    return () => modal.close();
  }, [review]);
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
    setAcknowledged(false);
    try {
      const validation = readCommandResult(await validateSchedule(captured.id));
      if (sequence.current !== serial) return;
      onValidation?.(validation);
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
    if (
      !activeValidation ||
      !activeValidation.complete ||
      activeValidation.truncated ||
      activeValidation.error_count ||
      (activeValidation.warning_count && !acknowledged)
    )
      return;
    const ids = activeValidation.findings
      .filter((f) => f.severity === "warning")
      .map((f) => f.id);
    const serial = ++sequence.current;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    setFailed(false);
    setAcknowledged(false);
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
            const validation = result.error.context
              .diagnostics as ValidationResult;
            if (validation) {
              setMessage("");
              setReview({ schedule: captured, validation, outcome: null });
              onValidation?.(validation);
            }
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
        className="btn btn-sm btn-primary"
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
  const errors =
    reviewValidation?.findings.filter((f) => f.severity === "error") ?? [];
  const openCount =
    review?.outcome?.open_shift_count ?? assignments.filter(isOpen).length;
  const rows = new Map(
    review ? assignments.map((a) => [a.id, a] as const) : [],
  );
  const firstBlocker = errors.map((f) => assignmentFor(f, rows)).find(Boolean);
  const incomplete = !reviewValidation?.complete || reviewValidation.truncated;
  const warningCount = reviewValidation?.warning_count ?? 0;
  const errorCount = reviewValidation?.error_count ?? 0;
  const jump = (id: string) => {
    setReview(null);
    onOpenAssignment(id);
  };
  const listProps = { rows, names: employeeNames, jump, busy };
  return (
    <div className="finalization-panel">
      {children(finalizeButton || null)}
      {message && !review && (failed || schedule.status === "final") && (
        <div
          className={`notice ${failed ? "notice-error" : "notice-success"}`}
          role={failed ? "alert" : "status"}
        >
          <p>{message}</p>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => setMessage("")}
          >
            Dismiss
          </button>
        </div>
      )}
      {celebrate && schedule.status === "final" && (
        <div className="celebration" aria-hidden="true">
          <span>✦</span>
          <span>✧</span>
          <span>✦</span>
          <span>✧</span>
          <span>✦</span>
        </div>
      )}

      {review && (
        <dialog
          closedby="any"
          className="dialog dialog-wide finalize-review-dialog"
          ref={dialog}
          onKeyDown={trapDialogFocus}
          aria-labelledby="review-title"
          onCancel={(e) => {
            e.preventDefault();
            if (!busy) setReview(null);
          }}
        >
          <h2 id="review-title">
            Review &amp; finalize · {review.schedule.name}
          </h2>
          <div className="review-split">
            <section
              className="review-queue"
              tabIndex={0}
              aria-label="Issue queue"
            >
              <h3>Blocking ({errorCount})</h3>
              {errors.length ? (
                <Findings findings={errors} {...listProps} />
              ) : (
                <p className="muted">No blocking errors reported.</p>
              )}
              <h3>Warnings ({warningCount})</h3>
              {reviewWarnings.length ? (
                <Findings findings={reviewWarnings} {...listProps} />
              ) : (
                <p className="muted">No warnings reported.</p>
              )}
              {errorCount > 0 && (
                <p className="notice notice-error">
                  Resolve blocking errors before finalizing.
                </p>
              )}
            </section>
            <section className="review-summary">
              <h3>Ready to share?</h3>
              <dl>
                <div>
                  <dt>Assigned shifts</dt>
                  <dd>
                    {assignments.length - openCount} / {assignments.length}
                  </dd>
                </div>
                <div>
                  <dt>Open shifts</dt>
                  <dd className={openCount ? "tag tag-warn" : "tag tag-ok"}>
                    {openCount}
                  </dd>
                </div>
                <div>
                  <dt>Blocking errors</dt>
                  <dd className={errorCount ? "tag tag-danger" : "tag tag-ok"}>
                    {errorCount}
                  </dd>
                </div>
                <div>
                  <dt>Rule warnings</dt>
                  <dd className="tag">
                    {
                      reviewWarnings.filter((f) => f.code !== "open_shift")
                        .length
                    }
                  </dd>
                </div>
              </dl>
              {incomplete && (
                <p className="notice notice-error">
                  Rule checks could not finish. Run review again before
                  finalizing.
                </p>
              )}
              {errorCount > 0 ? (
                <>
                  {firstBlocker ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => jump(firstBlocker.id)}
                    >
                      Resolve first blocker →
                    </button>
                  ) : (
                    <p className="notice notice-error">
                      Resolve the schedule-level errors before finalizing.
                    </p>
                  )}
                </>
              ) : (
                !incomplete && (
                  <>
                    <p className="notice notice-success">
                      Finalizing makes this schedule read-only for printing and
                      sharing. You can reopen it as a draft anytime.
                    </p>
                    {warningCount > 0 && (
                      <label className="review-ack">
                        <input
                          type="checkbox"
                          checked={acknowledged}
                          disabled={busy}
                          onChange={(e) => setAcknowledged(e.target.checked)}
                        />
                        I’ve reviewed all{" "}
                        {plural(warningCount, "warning", "warnings")}
                        {openCount > 0
                          ? ` (including ${plural(openCount, "open shift", "open shifts")})`
                          : ""}
                        .
                      </label>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={
                        busy || disabled || (warningCount > 0 && !acknowledged)
                      }
                      onClick={() => void submit()}
                    >
                      {busy ? "Finalizing…" : "Finalize schedule"}
                    </button>
                  </>
                )
              )}
              <button
                type="button"
                className="btn"
                disabled={busy || disabled}
                onClick={() => {
                  setReview(null);
                  onOpenPrintPreview();
                }}
              >
                Preview print &amp; export
              </button>
              <button
                type="button"
                className="btn btn-quiet"
                disabled={busy}
                onClick={() => setReview(null)}
              >
                Back to board
              </button>
            </section>
          </div>
        </dialog>
      )}
    </div>
  );
}
