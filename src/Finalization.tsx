import { onAppEvent } from "./lib/appEvents";
import type { SchedulingPolicy } from "./lib/schedulingPolicy";
import { displayLocalDate } from "./lib/localDate";
import { displayLocalDateTime } from "./lib/localDateTime";
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ModalDialog } from "./components/ModalDialog";
import {
  positionLabel,
  type AssignmentIndex,
  boardShiftClock,
} from "./lib/board";
import { readCommandResult, unreachableResult } from "./lib/ipc";
import { errorText } from "./lib/recordFeedback";
import type { Schedule } from "./lib/schedules";
import { useFindingPages } from "./schedule/useFindingPages";
import { FindingDetails } from "./schedule/FindingDetails";
import {
  finalizeSchedule,
  validateSchedule,
  type FinalizationOutcome,
  type Finding,
  type ValidationResult,
} from "./lib/validation";
import { plural } from "./lib/text";
import { useAnnouncement } from "./lib/announce";

const BoundaryReview = lazy(() =>
  import("./schedule/BoundaryReview").then((m) => ({
    default: m.BoundaryReview,
  })),
);

function assignmentFor(f: Finding, rows: AssignmentIndex) {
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
  rows: AssignmentIndex;
  names: ReadonlyMap<string, string>;
  jump: (id: string) => void;
  busy: boolean;
}) {
  const [selection, setSelection] = useState({ findings, page: 0 });
  const pages = useFindingPages(
    findings,
    selection.findings === findings ? selection.page : 0,
    (page) => setSelection({ findings, page }),
    findings[0]?.severity === "error" ? "errors" : "warnings",
    busy,
  );
  return (
    <>
      {pages.top}
      <ul className="finding-list">
        {pages.visible.map((f) => {
          const row = assignmentFor(f, rows);
          const date = f.operational_date ?? row?.schedule_date;
          const name = names.get(
            f.employee_id ?? row?.assigned_employee_id ?? "",
          );
          const label = (
            <span>
              <strong>
                <span aria-hidden="true">
                  {f.severity === "error" ? "!" : "▲"}{" "}
                </span>
                <span className="visually-hidden">
                  {f.severity === "error" ? "Error: " : "Warning: "}
                </span>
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
              className={
                f.severity === "error" ? "is-error" : "is-warning-item"
              }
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
              <FindingDetails finding={f} />
            </li>
          );
        })}
      </ul>
      {pages.bottom}
    </>
  );
}

/**
 * Single-step pre-validated Finalize for one schedule. Clicking Finalize checks
 * rules upfront so managers see either blocking errors immediately or a single
 * unified confirmation dialog with any warnings already listed.
 */
export function Finalization({
  schedule,
  schedules,
  planDetail,
  policy,
  unsavedNotes,
  disabled = false,
  onChanged,
  roster,
  onOpenAssignment,
  onOpenPrintPreview,
  onValidation,
  children,
}: {
  schedule: Schedule;
  schedules: readonly Schedule[];
  planDetail: string | undefined;
  policy: SchedulingPolicy;
  unsavedNotes: ReadonlyMap<string, string>;
  disabled?: boolean;
  onChanged: (schedule: Schedule, historyUnavailable?: boolean) => void;
  roster: AssignmentIndex;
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
  const [discardNotes, setDiscardNotes] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [celebrate, setCelebrate] = useState(false);
  const reviewValidation =
    review?.outcome?.validation ?? review?.validation ?? null;
  const incomplete = !reviewValidation?.complete || reviewValidation.truncated;
  const warningCount = reviewValidation?.warning_count ?? 0;
  const errorCount = reviewValidation?.error_count ?? 0;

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
    if (inFlight.current || disabled || busy || review) return;
    const captured = schedule;
    const serial = ++sequence.current;
    inFlight.current = true;
    setChecking(true);
    setMessage("");
    setFailed(false);
    setAcknowledged(false);
    setDiscardNotes(false);
    // The board remains editable during this read. A saved change also
    // invalidates useIssues, so don't seed it again with the older result.
    let changed = false;
    const invalidate = () => {
      changed = true;
    };
    const unsubscribe = onAppEvent("data-changed", invalidate);
    try {
      const validation = readCommandResult(await validateSchedule(captured.id));
      if (sequence.current !== serial) return;
      if (changed) {
        setFailed(true);
        setMessage(
          "The schedule or its rules changed during the check. Select Finalize again to review the latest changes.",
        );
        return;
      }
      onValidation?.(validation);
      setReview({ schedule: captured, validation, outcome: null });
    } catch (error) {
      if (sequence.current === serial) {
        setFailed(true);
        setMessage(errorText(error));
      }
    } finally {
      unsubscribe();
      inFlight.current = false;
      if (sequence.current === serial) setChecking(false);
    }
  }

  async function submit() {
    if (!review || inFlight.current || disabled) return;
    const captured = review.schedule;
    if (
      !reviewValidation ||
      incomplete ||
      errorCount ||
      (unsavedNotes.size && !discardNotes) ||
      (warningCount && !acknowledged)
    )
      return;
    const ids = reviewValidation.findings
      .filter((f) => f.severity === "warning")
      .map((f) => f.id);
    const serial = ++sequence.current;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    setFailed(false);
    setAcknowledged(false);
    setDiscardNotes(false);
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
          // The manager chose to cancel; closing the review is the feedback.
          setReview(null);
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
        // Stays focusable while it works, so focus returns here when the
        // review closes.
        disabled={disabled}
        aria-disabled={busy || checking || review !== null}
        onClick={() => void beginFinalize()}
      >
        {checking ? "Checking rules…" : "Finalize…"}
      </button>
    );

  const {
    errors,
    reviewWarnings,
    ruleWarnings,
    overtimeFindings,
    restFindings,
  } = useMemo(() => {
    const errors: Finding[] = [];
    const reviewWarnings: Finding[] = [];
    let ruleWarnings = 0;
    let overtimeFindings = 0;
    let restFindings = 0;
    for (const finding of reviewValidation?.findings ?? []) {
      if (finding.code === "overtime_week_exceeded") overtimeFindings++;
      if (
        finding.code === "minimum_rest_violation" ||
        finding.code === "recovery_rule_violation" ||
        finding.code === "consecutive_workdays_exceeded"
      )
        restFindings++;
      if (finding.severity === "error") errors.push(finding);
      else {
        reviewWarnings.push(finding);
        if (finding.code !== "open_shift") ruleWarnings++;
      }
    }
    return {
      errors,
      reviewWarnings,
      ruleWarnings,
      overtimeFindings,
      restFindings,
    };
  }, [reviewValidation]);
  const { rows: assignments, employeeNames } = roster;
  const openCount = review?.outcome?.open_shift_count ?? roster.openRows.length;
  const filledCount = assignments.length - openCount;
  const filledPercent =
    assignments.length > 0
      ? Math.round((filledCount / assignments.length) * 100)
      : null;
  const firstBlocker = errors
    .map((f) => assignmentFor(f, roster))
    .find(Boolean);
  const jump = (id: string) => {
    setReview(null);
    onOpenAssignment(id);
  };
  const listProps = { rows: roster, names: employeeNames, jump, busy };
  const showMessage =
    !!message && !review && (failed || schedule.status === "final");
  useAnnouncement(
    showMessage ? message : null,
    failed ? "assertive" : "polite",
  );
  return (
    <div className="finalization-panel">
      {children(finalizeButton || null)}
      {showMessage && (
        <div className={`notice ${failed ? "notice-error" : "notice-success"}`}>
          <p>
            {celebrate && schedule.status === "final" && (
              <span className="celebration-badge" aria-hidden="true">
                ✦
              </span>
            )}
            {message}
          </p>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => setMessage("")}
          >
            Dismiss
          </button>
        </div>
      )}

      {review && (
        <ModalDialog
          className="dialog finalize-review-dialog"
          aria-labelledby="review-title"
          busy={busy}
          onClose={() => setReview(null)}
        >
          <h2 id="review-title">
            Review &amp; finalize · {review.schedule.name}
            {planDetail && " · " + planDetail}
          </h2>
          <div className="review-split">
            <section className="review-queue" aria-label="Issue queue">
              <div className="review-section-head">
                <h3>Blocking ({errorCount})</h3>
                {errorCount > 0 ? (
                  <span className="tag tag-danger">Blocks lock</span>
                ) : incomplete ? (
                  <span className="tag">Not fully checked</span>
                ) : (
                  <span className="tag tag-ok">✓ Clear</span>
                )}
              </div>
              {errors.length > 0 && (
                <>
                  <Findings findings={errors} {...listProps} />
                  <p className="notice notice-error">
                    Resolve blocking errors before finalizing.
                  </p>
                </>
              )}

              <div className="review-section-head">
                <h3>Warnings ({warningCount})</h3>
                {warningCount === 0 ? (
                  <span className="tag tag-ok">✓ None</span>
                ) : (
                  <span className="tag tag-warn">Review</span>
                )}
              </div>
              {reviewWarnings.length > 0 && (
                <Findings findings={reviewWarnings} {...listProps} />
              )}

              <div className="review-section-head">
                <h3>Adjacent schedules</h3>
                <span className="tag">Advisory</span>
              </div>
              <Suspense
                fallback={<p role="status">Loading adjacent schedules…</p>}
              >
                <BoundaryReview
                  schedule={schedule}
                  schedules={schedules}
                  assignments={assignments}
                  policy={policy}
                />
              </Suspense>
            </section>
            <section className="review-summary">
              <h3>Readiness scorecard</h3>
              <div className="review-fill-meter">
                <div className="review-fill-row">
                  <span>1. Coverage filled</span>
                  <strong className="display">
                    {filledCount} / {assignments.length}
                    {filledPercent !== null ? ` (${filledPercent}%)` : ""}
                  </strong>
                </div>
                <div className="review-fill-track" aria-hidden="true">
                  <div
                    className={`review-fill-bar${openCount === 0 ? " is-ok" : " is-warn"}`}
                    style={{ width: `${filledPercent ?? 100}%` }}
                  />
                </div>
              </div>
              <dl>
                <div>
                  <dt>2. Blocking safety rules</dt>
                  <dd
                    className={
                      errorCount
                        ? "tag tag-danger"
                        : incomplete
                          ? "tag"
                          : "tag tag-ok"
                    }
                  >
                    {errorCount
                      ? `${errorCount} blocking`
                      : incomplete
                        ? "Not fully checked"
                        : "✓ Clear"}
                  </dd>
                </div>
                <div>
                  <dt>3. Overtime warnings</dt>
                  <dd
                    className={
                      overtimeFindings
                        ? "tag tag-warn"
                        : incomplete
                          ? "tag"
                          : "tag tag-ok"
                    }
                  >
                    {overtimeFindings
                      ? `${overtimeFindings} OT ${overtimeFindings === 1 ? "flag" : "flags"}`
                      : incomplete
                        ? "Not fully checked"
                        : "✓ 0 OT flags"}
                  </dd>
                </div>
                <div>
                  <dt>4. Rest &amp; streak health</dt>
                  <dd
                    className={
                      restFindings
                        ? "tag tag-warn"
                        : incomplete
                          ? "tag"
                          : "tag tag-ok"
                    }
                  >
                    {restFindings
                      ? `${restFindings} rest/streak`
                      : incomplete
                        ? "Not fully checked"
                        : "✓ Clear"}
                  </dd>
                </div>
                <div>
                  <dt>5. Open &amp; advisory items</dt>
                  <dd
                    className={
                      openCount || ruleWarnings ? "tag tag-warn" : "tag tag-ok"
                    }
                  >
                    {openCount} open · {ruleWarnings} warn
                  </dd>
                </div>
              </dl>
              {incomplete && (
                <p className="notice notice-error">
                  Rule checks couldn’t finish, so this schedule can’t be
                  finalized yet.
                </p>
              )}
              {errorCount > 0 ? (
                firstBlocker ? (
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
                )
              ) : (
                !incomplete && (
                  <>
                    <p className="notice notice-success">
                      Finalizing makes this schedule read-only for printing and
                      sharing. You can reopen it as a draft anytime.
                    </p>
                    {unsavedNotes.size > 0 && (
                      <div className="notice notice-warn">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => {
                            const first = unsavedNotes.keys().next().value;
                            if (first) jump(first);
                          }}
                        >
                          Review unsaved notes ({unsavedNotes.size})
                        </button>
                        <label className="review-ack">
                          <input
                            type="checkbox"
                            checked={discardNotes}
                            disabled={busy}
                            onChange={(e) => setDiscardNotes(e.target.checked)}
                          />{" "}
                          Discard unsaved notes when finalizing
                        </label>
                      </div>
                    )}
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
                        busy ||
                        disabled ||
                        (unsavedNotes.size > 0 && !discardNotes) ||
                        (warningCount > 0 && !acknowledged)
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
        </ModalDialog>
      )}
    </div>
  );
}
