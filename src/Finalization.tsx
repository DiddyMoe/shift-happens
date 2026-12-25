import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useWindowDraft } from "./hooks/useWindowDraft";
import { useAnnouncement } from "./lib/announce";
import type { AssignmentIndex } from "./lib/board";
import { focusNearestHeading } from "./lib/focusNearestHeading";
import { unreachableResult } from "./lib/ipc";
import { errorText } from "./lib/recordFeedback";
import type { Schedule } from "./lib/schedules";
import type { SchedulingPolicy } from "./lib/schedulingPolicy";
import { plural } from "./lib/text";
import { finalizeSchedule, type ValidationResult } from "./lib/validation";
import { AcceptedNotes } from "./schedule/CauseParts";
import { hasUsableNote } from "./schedule/causes";
import { ReviewPage, type ReviewView } from "./schedule/ReviewPage";
import type { Issues } from "./schedule/useIssues";
import { usePinForNotes } from "./schedule/usePinForNotes";

const freshView: ReviewView = {
  selected: null,
  notes: new Map(),
  page: 0,
  opened: null,
};

/**
 * Finalizing one schedule: the button that starts it, the review that takes the
 * place of the board, and what came of it. Typed notes live here, so they last
 * while a shift is opened from the review.
 */
export function Finalization({
  schedule,
  schedules,
  planDetail,
  policy,
  issues,
  unsavedNotes,
  pinSchedule,
  isReviewing,
  onReview,
  onLeaveReview,
  disabled = false,
  onChanged,
  roster,
  onOpenAssignment,
  onQuickAssign,
  onAddShift,
  onOpenPrintPreview,
  resultBar,
  children,
}: {
  schedule: Schedule;
  schedules: readonly Schedule[];
  planDetail: string | undefined;
  policy: SchedulingPolicy;
  issues: Issues;
  unsavedNotes: ReadonlyMap<string, string>;
  pinSchedule: () => void;
  isReviewing: boolean;
  onReview: () => void;
  onLeaveReview: () => void;
  disabled?: boolean;
  onChanged: (schedule: Schedule, historyUnavailable?: boolean) => void;
  roster: AssignmentIndex;
  onOpenAssignment: (id: string, isSwap?: boolean) => void;
  onQuickAssign?:
    ((assignmentId: string, employeeId: string) => void) | undefined;
  onAddShift: () => void;
  onOpenPrintPreview: () => void;
  resultBar?: ReactNode;
  children: (finalizeButton: ReactNode) => ReactNode;
}) {
  const [view, setView] = useState(freshView);
  // The unsaved notes the manager agreed to discard. A note that was added or
  // changed since then asks again.
  const [agreedNotes, setAgreedNotes] = useState<ReadonlyMap<
    string,
    string
  > | null>(null);
  const discardNotes =
    agreedNotes !== null &&
    [...unsavedNotes].every(([id, text]) => agreedNotes.get(id) === text);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const sequence = useRef(0);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [celebrate, setCelebrate] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const isDraft = schedule.status === "draft" && !schedule.archived_at;
  const { accepted } = issues.accepts;
  // A note without its warning stays, in case the warning comes back. But the
  // review no longer shows it, so there is nothing to warn about.
  const hasNote = useMemo(
    () => hasUsableNote(view.notes, issues.result, accepted),
    [view.notes, issues.result, accepted],
  );
  useWindowDraft(isDraft && hasNote, `review notes for ${schedule.name}`);
  usePinForNotes(isDraft && hasNote, pinSchedule);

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

  function fail(text: string) {
    setFailed(true);
    setMessage(text);
  }

  /** The review now shows what the last check did not know about. */
  function showChanges(found: ValidationResult) {
    issues.seed(found);
    setView((view) => ({ ...view, selected: null, page: 0 }));
    fail(
      "Something changed since the last check. Look at what is left, then finalize.",
    );
  }

  async function submit() {
    const { result, counts } = issues;
    if (
      inFlight.current ||
      disabled ||
      !result?.complete ||
      result.truncated ||
      !counts ||
      counts.toFix + counts.toCheck + counts.open > 0 ||
      (unsavedNotes.size && !discardNotes)
    )
      return;
    // Every warning goes along, the ones that time off explains too.
    const ids = result.findings
      .filter((f) => f.severity === "warning")
      .map((f) => f.id);
    const captured = schedule;
    const openCount = roster.openRows.length;
    const serial = ++sequence.current;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      const result = await finalizeSchedule(
        captured.id,
        captured.revision,
        ids,
      );
      if (sequence.current !== serial) return;
      switch (result.status) {
        case "success": {
          const { schedule: final, validation } = result.data;
          setView(freshView);
          setAgreedNotes(null);
          setMessage(
            [
              openCount
                ? `${captured.name} is final, with ${plural(openCount, "open shift")}.`
                : `${captured.name} is final and ready to share.`,
              ...(result.warnings ?? []).map((w) => w.message),
            ].join(" "),
          );
          setCelebrate(
            validation !== null &&
              validation.error_count === 0 &&
              validation.warning_count === 0 &&
              openCount === 0 &&
              validation.complete,
          );
          onChanged(
            final,
            result.warnings?.some((w) => w.code === "history_unavailable") ??
              false,
          );
          break;
        }
        case "no_change":
          setMessage(`${captured.name} is already finalized.`);
          onChanged(result.data.schedule);
          break;
        case "requires_confirmation":
          if (result.data.validation) showChanges(result.data.validation);
          else fail("Something changed since the last check. Finalize again.");
          break;
        case "blocked": {
          const found =
            result.error.code === "finalization_blocked" &&
            (result.error.context.diagnostics as ValidationResult | undefined);
          if (found) showChanges(found);
          else fail(result.error.message);
          break;
        }
        case "stale_revision":
          fail(`${result.error.message} Reload this schedule, then try again.`);
          onChanged(captured);
          break;
        case "validation_error":
        case "failure":
          fail(result.error.message);
          break;
        case "canceled":
          break;
        case "requires_overwrite":
          fail(
            "Something unexpected happened while finalizing. Reload the app and try again.",
          );
          break;
        default:
          unreachableResult(result);
      }
    } catch (error) {
      if (sequence.current === serial) fail(errorText(error));
    } finally {
      inFlight.current = false;
      if (sequence.current === serial) setBusy(false);
    }
  }

  const showsReview = isReviewing && isDraft;
  const showsMessage =
    !!message && !showsReview && (failed || schedule.status === "final");
  useAnnouncement(
    showsMessage ? message : null,
    failed ? "assertive" : "polite",
  );
  function clearMessage() {
    setMessage("");
    setFailed(false);
  }
  function openReview() {
    clearMessage();
    setView({ ...view, opened: null });
    onReview();
  }
  if (showsReview)
    return (
      <ReviewPage
        schedule={schedule}
        schedules={schedules}
        planDetail={planDetail}
        roster={roster}
        policy={policy}
        issues={issues}
        view={view}
        onViewChange={(update) => {
          // Moving on from a failed attempt retires its message.
          clearMessage();
          setView(update);
        }}
        unsavedNotes={unsavedNotes}
        discardNotes={discardNotes}
        onDiscardNotes={(on) => setAgreedNotes(on ? unsavedNotes : null)}
        busy={busy}
        disabled={disabled}
        message={failed ? message : ""}
        onFinalize={() => void submit()}
        onBack={() => {
          focusAfterRender(() => button.current);
          onLeaveReview();
        }}
        onOpenAssignment={onOpenAssignment}
        onQuickAssign={onQuickAssign}
        onAddShift={onAddShift}
        onOpenPrintPreview={onOpenPrintPreview}
        resultBar={resultBar}
      />
    );
  return (
    <div className="finalization-panel">
      {children(
        isDraft && (
          <button
            ref={button}
            type="button"
            className="btn btn-sm btn-primary"
            disabled={disabled}
            onClick={openReview}
          >
            Review and finalize
          </button>
        ),
      )}
      {showsMessage && (
        <div
          className={`notice finalize-notice ${failed ? "notice-error" : "notice-success"}`}
        >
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
            onClick={(event) => {
              focusNearestHeading(event);
              setMessage("");
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      {schedule.status === "final" && <AcceptedNotes accepted={accepted} />}
    </div>
  );
}
