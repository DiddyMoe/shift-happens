import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router";
import { BackIcon, CheckIcon, PrintIcon } from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { formatHours } from "../lib/duration";
import type { Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { ACCEPT_NOTE_LIMIT, type ValidationResult } from "../lib/validation";
import { Confirmation, LoadError } from "../RecordControls";
import { FindingList, ShortHours } from "./CauseParts";
import {
  aboutHours,
  asSentence,
  causeKey,
  causeLink,
  causeNames,
  causeNotes,
  causeText,
  findCause,
  fineChecks,
  groupCauses,
  hoursShortage,
  reopenedNote,
  reviewText,
  saysEverything,
  scheduleDates,
  suggestedNote,
  type Cause,
  type CauseNames,
} from "./causes";
import { OpenRows, PreferenceRows, type OpenShift } from "./ReviewRows";
import { Shortfalls } from "./Shortfalls";
import { useBoundary, type Boundary } from "./useBoundary";
import type { Issues } from "./useIssues";

const BoundaryReview = lazy(() =>
  import("./BoundaryReview").then((m) => ({ default: m.BoundaryReview })),
);

/** What the page shows. It outlives the page, so opening a shift and coming
 * back loses neither the place nor a typed note. */
export interface ReviewView {
  /** The chosen decision, or `ADJACENT`. Null picks the first. */
  readonly selected: string | null;
  /** Notes typed but not yet kept, by cause. */
  readonly notes: ReadonlyMap<string, string>;
  /** The page of a long list of findings. */
  readonly page: number;
  /** The finding whose shift was opened from here. */
  readonly opened: string | null;
}

const ADJACENT = "adjacent";
const noCauses: readonly Cause[] = [];
const noChecks: readonly string[] = [];

const isOpen = (cause: Cause) => cause.state === "open";

/** What crosses the edges of the schedule, or null until a neighbor is read. */
function boundaryText(
  {
    alerts,
    longRuns,
    overtime,
    checking,
    hasEdge,
    sides,
    previous,
    next,
  }: Boundary,
  policy: SchedulingPolicy,
) {
  if (checking) return "Checking…";
  if (previous.error || next.error) return "Could not be checked";
  if (!hasEdge) return null;
  const found = [
    alerts.length &&
      plural(alerts.length, "short rest or overlap", "short rests or overlaps"),
    longRuns &&
      `${plural(longRuns, "run")} over ${plural(policy.maxConsecutiveWorkdays, "day")}`,
    overtime &&
      `${plural(overtime, "person", "people")} over ${formatHours(policy.weeklyOvertimeThresholdMinutes)} in a week`,
  ].filter(Boolean);
  return found.length ? found.join(", ") : `No rule is broken between ${sides}`;
}

/**
 * What must be settled before finalizing, with the largest groups first. A row
 * keeps its place when it is accepted. When only part of a group is accepted,
 * the rest stands above it.
 */
function decisionsOf(causes: readonly Cause[]) {
  const shown = causes.filter((cause) => cause.state !== "explained");
  const sizes = new Map<string, number>();
  for (const { id, findings } of shown) {
    const key = causeKey(id);
    sizes.set(key, (sizes.get(key) ?? 0) + findings.length);
  }
  const size = (cause: Cause) => sizes.get(causeKey(cause.id)) ?? 0;
  return shown.sort(
    (a, b) =>
      Number(b.severity === "error") - Number(a.severity === "error") ||
      size(b) - size(a) ||
      causeKey(a.id).localeCompare(causeKey(b.id)) ||
      Number(isOpen(b)) - Number(isOpen(a)),
  );
}

/** Review of one draft before it is finalized, in place of the board. */
export function ReviewPage({
  schedule,
  schedules,
  planDetail,
  roster,
  policy,
  issues,
  view,
  onViewChange,
  unsavedNotes,
  discardNotes,
  onDiscardNotes,
  busy,
  disabled,
  message,
  onFinalize,
  onBack,
  onOpenAssignment,
  onQuickAssign,
  onAddShift,
  onOpenPrintPreview,
  resultBar,
}: {
  schedule: Schedule;
  schedules: readonly Schedule[];
  planDetail: string | undefined;
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  issues: Issues;
  view: ReviewView;
  onViewChange: (update: (view: ReviewView) => ReviewView) => void;
  unsavedNotes: ReadonlyMap<string, string>;
  discardNotes: boolean;
  onDiscardNotes: (value: boolean) => void;
  /** The schedule is being finalized. */
  busy: boolean;
  /** Something else is being saved. */
  disabled: boolean;
  /** Why the last attempt did not work. */
  message: string;
  onFinalize: () => void;
  onBack: () => void;
  onOpenAssignment: (id: string, isSwap?: boolean) => void;
  onQuickAssign?:
    ((assignmentId: string, employeeId: string) => void) | undefined;
  onAddShift: () => void;
  onOpenPrintPreview: () => void;
  resultBar?: ReactNode;
}) {
  const { result, accepts, status } = issues;
  const { accepted } = accepts;
  const names = useMemo(() => causeNames(roster), [roster]);
  const decisions = useMemo(
    () => (result ? decisionsOf(groupCauses(result, accepted)) : noCauses),
    [result, accepted],
  );
  const fine = useMemo(
    () => (result ? fineChecks(result) : noChecks),
    [result],
  );
  const boundary = useBoundary(schedule, schedules, roster.rows, policy);
  const adjacent = [...boundary.previous.options, ...boundary.next.options];
  const left = decisions.filter(isOpen);
  const problems = left.filter((cause) => cause.severity === "error");
  const showsAdjacent = view.selected === ADJACENT && adjacent.length > 0;
  const current = showsAdjacent
    ? undefined
    : (view.selected && findCause(decisions, view.selected)) ||
      left[0] ||
      decisions[0];
  const isLocked = busy || disabled;

  const root = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const nav = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const finalizeButton = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  /** Counts the moves to another decision or a shift. A save that ends after
   * one leaves the place and the focus alone. */
  const moves = useRef(0);
  useAnnouncement(status === "checking" ? "Checking rules…" : null);
  useAnnouncement(message, "assertive");
  useAnnouncement(accepts.acceptError, "assertive");

  const canFinalize =
    result !== null &&
    result.complete &&
    !result.truncated &&
    !left.length &&
    (!unsavedNotes.size || discardNotes);

  // The control that led here is gone, and so is a row whose shift changed.
  const placeFocus = useEffectEvent(() => {
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== title.current &&
      active.checkVisibility()
    )
      return;
    const opened =
      result &&
      view.opened &&
      root.current?.querySelector<HTMLElement>(
        `[data-finding-id="${CSS.escape(view.opened)}"]`,
      );
    const target = opened
      ? opened
      : result && view.opened && left.length
        ? heading.current
        : canFinalize
          ? finalizeButton.current
          : title.current;
    target?.focus();
  });
  const hasResult = result !== null;
  useEffect(() => placeFocus(), [hasResult]);

  /** In a narrow window the page scrolls, so the decision goes to its top. */
  function showDecision() {
    article.current?.scrollIntoView();
    return heading.current;
  }
  function select(selected: string, moveFocus = false) {
    // In a narrow window the decision is below the list it was chosen from.
    const isBelow =
      nav.current &&
      article.current &&
      article.current.getBoundingClientRect().top >=
        nav.current.getBoundingClientRect().bottom - 1;
    if (moveFocus || isBelow) focusAfterRender(showDecision);
    moves.current += 1;
    onViewChange((view) => ({ ...view, selected, page: 0 }));
  }
  function withNote(
    { notes: typed }: ReviewView,
    cause: Cause,
    note: string | undefined,
  ) {
    const notes = new Map(typed);
    if (note === undefined || (result && note === suggestedNote(cause, result)))
      notes.delete(causeKey(cause.id));
    else notes.set(causeKey(cause.id), note);
    return notes;
  }
  async function accept(cause: Cause, note: string) {
    const at = decisions.indexOf(cause);
    const next =
      [...decisions.slice(at + 1), ...decisions.slice(0, at)].find(isOpen) ??
      null;
    const move = moves.current;
    if (!(await accepts.accept(cause.findings, note))) return;
    const stayed = moves.current === move;
    if (stayed)
      focusAfterRender(() =>
        next ? showDecision() : (finalizeButton.current ?? heading.current),
      );
    onViewChange((view) => ({
      ...view,
      ...(stayed && { selected: next?.id ?? cause.id, page: 0 }),
      notes: withNote(view, cause, undefined),
    }));
  }
  async function undo(cause: Cause) {
    const move = moves.current;
    if (!(await accepts.undoAccept(cause.findings))) return;
    const stayed = moves.current === move;
    if (stayed)
      focusAfterRender(
        () =>
          article.current?.querySelector("input[type=text]") ?? heading.current,
      );
    onViewChange((view) => ({
      ...view,
      ...(stayed && { selected: cause.id }),
      notes: withNote(
        view,
        cause,
        reopenedNote(cause, accepted, view.notes.get(causeKey(cause.id))),
      ),
    }));
  }
  const openShift: OpenShift = (returnTo, id, isSwap = false) => {
    moves.current += 1;
    onViewChange((view) => ({
      ...view,
      selected: current?.id ?? view.selected,
      opened: returnTo,
    }));
    onOpenAssignment(id, isSwap);
  };

  const [confirmAcceptAll, setConfirmAcceptAll] = useState(false);
  const [acceptingAll, setAcceptingAll] = useState(false);
  const total = roster.rows.length;
  const firstUnsaved = unsavedNotes.keys().next().value;
  const checkComplete = result !== null && result.complete && !result.truncated;
  const openWarnings = left.filter((c) => c.severity === "warning");
  const openCause = decisions.find((c) => c.kind === "open");
  const settledCount = decisions.length - left.length;
  const readinessPct = !checkComplete
    ? 0
    : decisions.length === 0
      ? 100
      : Math.round((settledCount / decisions.length) * 100);
  const boundaryIssues =
    boundary.alerts.length + boundary.longRuns + boundary.overtime;

  async function acceptAllWarnings() {
    if (
      isLocked ||
      accepts.isAccepting ||
      acceptingAll ||
      openWarnings.length === 0 ||
      !result
    )
      return;
    setAcceptingAll(true);
    const clearedKeys: string[] = [];
    try {
      for (const cause of openWarnings) {
        const note =
          view.notes.get(causeKey(cause.id)) ?? suggestedNote(cause, result);
        const ok = await accepts.accept(cause.findings, note);
        if (!ok) break;
        clearedKeys.push(causeKey(cause.id));
      }
      if (clearedKeys.length > 0) {
        onViewChange((cur) => {
          const nextNotes = new Map(cur.notes);
          for (const key of clearedKeys) nextNotes.delete(key);
          return { ...cur, notes: nextNotes };
        });
        focusAfterRender(() => finalizeButton.current ?? heading.current);
      }
    } finally {
      setAcceptingAll(false);
      setConfirmAcceptAll(false);
    }
  }

  return (
    <div
      className="review-page"
      ref={root}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || busy) return;
        e.preventDefault();
        onBack();
      }}
    >
      <header className="review-head">
        <button
          type="button"
          className="btn"
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onBack();
          }}
        >
          <BackIcon />
          Back to schedule
        </button>
        <h1 id="page-title" ref={title} tabIndex={-1}>
          Review {scheduleDates(schedule)}
          {planDetail && <small> {planDetail}</small>}
        </h1>
        <span className="tag tag-draft">Draft</span>
      </header>

      {/* Surface 12 Bold: Interactive 4-Pillar Launch Readiness Cockpit */}
      <div
        className="review-cockpit"
        role="region"
        aria-label="Launch readiness pillars"
      >
        <div className="review-pillars">
          <button
            type="button"
            className={`review-pillar${roster.openRows.length === 0 ? " is-ok" : " is-warn"}`}
            disabled={!openCause}
            onClick={() => {
              if (openCause) select(openCause.id, true);
            }}
          >
            <span>Coverage</span>
            <strong>
              {roster.openRows.length === 0
                ? "All filled"
                : `${roster.openRows.length} open`}
            </strong>
          </button>
          <button
            type="button"
            className={`review-pillar${!checkComplete ? " is-warn" : problems.length === 0 ? " is-ok" : " is-error"}`}
            disabled={!problems[0]}
            onClick={() => {
              if (problems[0]) select(problems[0].id, true);
            }}
          >
            <span>Rules</span>
            <strong>
              {!checkComplete
                ? status === "checking"
                  ? "Checking…"
                  : "Recheck needed"
                : problems.length === 0
                  ? "0 blockers"
                  : `${problems.length} to fix`}
            </strong>
          </button>
          <button
            type="button"
            className={`review-pillar${boundaryIssues === 0 ? " is-ok" : " is-warn"}`}
            disabled={adjacent.length === 0}
            onClick={() => {
              if (adjacent.length > 0) select(ADJACENT, true);
            }}
          >
            <span>Boundaries</span>
            <strong>
              {boundary.checking
                ? "Checking…"
                : !boundary.hasEdge
                  ? "No neighbors"
                  : boundaryIssues === 0
                    ? "Clean"
                    : `${boundaryIssues} alerts`}
            </strong>
          </button>
          <button
            type="button"
            className={`review-pillar${!checkComplete ? " is-warn" : openWarnings.length === 0 ? " is-ok" : " is-warn"}`}
            disabled={!openWarnings[0]}
            onClick={() => {
              if (openWarnings[0]) select(openWarnings[0].id, true);
            }}
          >
            <span>Decisions</span>
            <strong>
              {!checkComplete
                ? "Waiting…"
                : decisions.length === 0
                  ? "Ready"
                  : `${settledCount}/${decisions.length} settled`}
            </strong>
          </button>
        </div>
        <div className="review-cockpit-right">
          <div
            className="review-progress"
            aria-label={
              checkComplete
                ? `Launch readiness ${readinessPct}%`
                : "Rule check incomplete"
            }
          >
            <span style={{ width: `${readinessPct}%` }} />
          </div>
          {checkComplete &&
            openWarnings.length > 1 &&
            problems.length === 0 && (
              <button
                type="button"
                className="btn btn-sm"
                aria-disabled={
                  isLocked || accepts.isAccepting || acceptingAll || undefined
                }
                onClick={() => {
                  if (!isLocked && !accepts.isAccepting && !acceptingAll)
                    setConfirmAcceptAll(true);
                }}
              >
                {acceptingAll
                  ? "Accepting…"
                  : `Accept all ${openWarnings.length} warnings…`}
              </button>
            )}
        </div>
      </div>
      {resultBar && <div className="review-result-pin">{resultBar}</div>}
      {confirmAcceptAll && (
        <Confirmation
          title={`Accept all ${openWarnings.length} warnings?`}
          confirmLabel={`Accept all ${openWarnings.length}`}
          busy={acceptingAll}
          onCancel={() => setConfirmAcceptAll(false)}
          onConfirm={() => void acceptAllWarnings()}
        >
          <p>
            This records acceptance for all{" "}
            <strong>{plural(openWarnings.length, "remaining warning")}</strong>{" "}
            using each item&rsquo;s current or suggested note. You can still
            undo any decision before finalizing.
          </p>
        </Confirmation>
      )}

      <div className="review-body">
        <div className="review-side">
          <nav aria-label="Decisions" ref={nav}>
            {result && (
              <>
                <h2>
                  {left.length
                    ? [
                        problems.length && `${problems.length} to fix`,
                        left.length > problems.length &&
                          `${left.length - problems.length} to decide`,
                      ]
                        .filter(Boolean)
                        .join(", ")
                    : decisions.length
                      ? "All decided"
                      : "Nothing to decide"}
                </h2>
                <ul>
                  {decisions.map((cause) => {
                    const { label, summary } = causeText(cause, result, names);
                    const isAccepted = cause.state === "accepted";
                    return (
                      <li key={cause.id}>
                        <button
                          type="button"
                          className={`review-item${isAccepted ? " is-accepted" : cause.severity === "error" ? " is-error" : ""}`}
                          aria-current={cause === current || undefined}
                          onClick={() => select(cause.id)}
                        >
                          <i>
                            {isAccepted ? <CheckIcon /> : cause.findings.length}
                          </i>
                          <span>
                            <b>{label}</b>
                            <small>
                              {!isAccepted
                                ? summary
                                : left.some(
                                      (c) =>
                                        causeKey(c.id) === causeKey(cause.id),
                                    )
                                  ? `${cause.findings.length} accepted`
                                  : "Accepted"}
                            </small>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </nav>
          {adjacent.length > 0 && (
            <div className="review-adjacent">
              <h2>Good to know</h2>
              <button
                type="button"
                className="review-item"
                aria-current={showsAdjacent || undefined}
                onClick={() => select(ADJACENT)}
              >
                <span>
                  <b>Schedules before and after</b>
                  <small>
                    {boundaryText(boundary, policy) ??
                      adjacent.map(scheduleDates).join(", ")}
                  </small>
                </span>
              </button>
            </div>
          )}
          {fine.length > 0 && (
            <div className="review-fine">
              <h2>Already fine{adjacent.length > 0 && " in this schedule"}</h2>
              <ul>
                {fine.map((text) => (
                  <li key={text}>
                    <CheckIcon />
                    {text}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <article
          ref={article}
          key={current ? causeKey(current.id) : (view.selected ?? "")}
          aria-labelledby="review-subject"
        >
          <div className="review-scroll">
            {message && <p className="notice notice-error">{message}</p>}
            {accepts.acceptError && (
              <p className="notice notice-error">{accepts.acceptError}</p>
            )}
            {status === "failed" && (
              <LoadError
                message={issues.error}
                onRetry={() => void issues.run()}
              />
            )}
            {result && (!result.complete || result.truncated) && (
              <p className="notice notice-error">
                {result.truncated
                  ? "There is more than this list can hold. Fix some of these, then recheck."
                  : "The check could not finish, so finalizing is paused until you recheck."}{" "}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void issues.run()}
                >
                  Recheck
                </button>
              </p>
            )}
            {firstUnsaved !== undefined && (
              <div className="notice notice-warn review-unsaved">
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-disabled={isLocked || undefined}
                  onClick={() => {
                    if (!isLocked) onOpenAssignment(firstUnsaved);
                  }}
                >
                  Review unsaved notes ({unsavedNotes.size})
                </button>
                <label>
                  <input
                    type="checkbox"
                    checked={discardNotes}
                    disabled={busy}
                    onChange={(e) => onDiscardNotes(e.target.checked)}
                  />{" "}
                  Discard unsaved notes when finalizing
                </label>
              </div>
            )}
            {showsAdjacent ? (
              <>
                <h2 id="review-subject" ref={heading} tabIndex={-1}>
                  Schedules before and after
                </h2>
                <Suspense
                  fallback={<LoadingLine text="Loading adjacent schedules…" />}
                >
                  <BoundaryReview
                    schedule={schedule}
                    roster={roster}
                    policy={policy}
                    boundary={boundary}
                    onOpenAssignment={(id) => onOpenAssignment(id)}
                  />
                </Suspense>
              </>
            ) : result && current ? (
              <Decision
                cause={current}
                result={result}
                names={names}
                heading={heading}
              >
                {current.kind === "hours" ? (
                  <HoursBody
                    cause={current}
                    result={result}
                    names={names}
                    roster={roster}
                    schedule={schedule}
                    opened={view.opened}
                    disabled={isLocked}
                    onOpen={openShift}
                    onAddShift={onAddShift}
                  />
                ) : current.kind === "open" ? (
                  <OpenRows
                    cause={current}
                    names={names}
                    roster={roster}
                    schedule={schedule}
                    policy={policy}
                    opened={view.opened}
                    disabled={isLocked}
                    onOpen={openShift}
                    onQuickAssign={onQuickAssign}
                  />
                ) : current.kind === "preference" ? (
                  <PreferenceRows
                    cause={current}
                    names={names}
                    opened={view.opened}
                    disabled={isLocked}
                    onOpen={openShift}
                  />
                ) : (
                  <OtherBody
                    cause={current}
                    names={names}
                    roster={roster}
                    schedule={schedule}
                    policy={policy}
                    page={view.page}
                    onPage={(page) =>
                      onViewChange((view) => ({ ...view, page }))
                    }
                    disabled={isLocked}
                    onOpen={openShift}
                  />
                )}
              </Decision>
            ) : (
              <>
                <h2 id="review-subject" ref={heading} tabIndex={-1}>
                  {result
                    ? "Nothing to decide"
                    : status === "checking"
                      ? "Checking rules…"
                      : "Not checked yet"}
                </h2>
                <p className="review-lead">
                  {result
                    ? result.complete
                      ? "The check found nothing that needs your say."
                      : "The check did not finish."
                    : status === "checking"
                      ? "This takes a moment on a long schedule."
                      : "The rules must be checked before you can finalize."}
                </p>
              </>
            )}
          </div>
          {current && result && (
            <DecisionBar
              cause={current}
              note={
                view.notes.get(causeKey(current.id)) ??
                suggestedNote(current, result)
              }
              kept={causeNotes(current, accepted)}
              isSaving={accepts.isAccepting || isLocked}
              onNote={(note) =>
                onViewChange((view) => ({
                  ...view,
                  notes: withNote(view, current, note),
                }))
              }
              onAccept={(note) => void accept(current, note)}
              onUndo={() => void undo(current)}
            />
          )}
        </article>
      </div>

      <footer className="review-foot">
        <p>
          <b>
            {total - roster.openRows.length}/{total} shifts filled.
          </b>{" "}
          Finalizing makes the schedule read-only. You can reopen it as a draft.
        </p>
        <button
          type="button"
          className="btn"
          aria-disabled={isLocked || undefined}
          onClick={() => {
            if (!isLocked) onOpenPrintPreview();
          }}
        >
          <PrintIcon />
          Preview print
        </button>
        <FinalizeButton
          buttonRef={finalizeButton}
          status={status}
          result={result}
          problems={problems.length}
          left={left.length}
          hasUnsaved={unsavedNotes.size > 0 && !discardNotes}
          busy={busy}
          disabled={disabled}
          onCheck={() => {
            focusAfterRender(() => title.current, true);
            void issues.run();
          }}
          onNext={() => {
            const next = problems[0] ?? left[0];
            if (next) select(next.id, true);
          }}
          onNotes={() => {
            if (firstUnsaved !== undefined) onOpenAssignment(firstUnsaved);
          }}
          onFinalize={onFinalize}
        />
      </footer>
    </div>
  );
}

function Decision({
  cause,
  result,
  names,
  heading,
  children,
}: {
  cause: Cause;
  result: ValidationResult;
  names: CauseNames;
  heading: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  const { title, lead } = reviewText(cause, result, names);
  return (
    <>
      <h2 id="review-subject" ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {lead && <p className="review-lead">{lead}</p>}
      {children}
    </>
  );
}

/** Too few hours: the two totals, who is short, and the ways out. */
function HoursBody({
  cause,
  result,
  names,
  roster,
  schedule,
  opened,
  disabled,
  onOpen,
  onAddShift,
}: {
  cause: Cause;
  result: ValidationResult;
  names: CauseNames;
  roster: AssignmentIndex;
  schedule: Schedule;
  opened: string | null;
  disabled: boolean;
  onOpen: OpenShift;
  onAddShift: () => void;
}) {
  const shortage = hoursShortage(result);
  const link = causeLink(cause);
  const hasOpenings = roster.openRows.some((r) => !r.locked);
  return (
    <>
      {shortage && (
        <dl className="review-bars">
          <div>
            <dt>Weekly minimums, added up</dt>
            <dd>{formatHours(shortage.minimum)} a week</dd>
          </div>
          <div className="is-schedule">
            <dt>Hours in the schedule</dt>
            <dd
              style={
                {
                  "--share": shortage.shifts / shortage.minimum,
                } as CSSProperties
              }
            >
              {formatHours(shortage.shifts)} a week
            </dd>
          </div>
        </dl>
      )}
      <div className="review-two">
        <ShortHours cause={cause} names={names} />
        <div>
          <h3>What you can do</h3>
          <ul className="review-options">
            {!shortage && <li>Give more shifts to the people who are short</li>}
            {link && (
              <li>
                <Link to={link.to}>Lower a minimum</Link> if these hours are out
                of date
              </li>
            )}
            <li>
              <button
                type="button"
                className="btn-link"
                aria-disabled={disabled || undefined}
                onClick={() => {
                  if (!disabled) onAddShift();
                }}
              >
                Add shifts
              </button>{" "}
              such as a project day
              {shortage && `, ${aboutHours(shortage)} a week`}
            </li>
            <li>Accept it and keep a note with the schedule</li>
          </ul>
        </div>
      </div>
      {hasOpenings && (
        <div className="review-shortfalls">
          <Shortfalls
            shortfalls={cause.findings}
            result={result}
            employeeNames={roster.employeeNames}
            assignments={roster.rows}
            schedule={schedule}
            disabled={disabled}
            returnFocus={opened}
            onOpenAssignment={(focus, id) => onOpen(focus, id)}
          />
        </div>
      )}
    </>
  );
}

function OtherBody({
  cause,
  names,
  roster,
  schedule,
  policy,
  page,
  onPage,
  disabled,
  onOpen,
}: {
  cause: Cause;
  names: CauseNames;
  roster: AssignmentIndex;
  schedule: Schedule;
  policy: SchedulingPolicy;
  page: number;
  onPage: (page: number) => void;
  disabled: boolean;
  onOpen: OpenShift;
}) {
  const link = causeLink(cause);
  return (
    <>
      <FindingList
        findings={cause.findings}
        names={names}
        roster={roster}
        schedule={schedule}
        page={page}
        onPage={onPage}
        hasText={!saysEverything(cause)}
        disabled={disabled}
        policy={policy}
        onOpen={(returnTo, id, _employee, isSwap) =>
          onOpen(returnTo, id, isSwap)
        }
      />
      {link && (
        <p className="review-link">
          <Link to={link.to}>{link.label}</Link>
        </p>
      )}
    </>
  );
}

/** Accepts a decision with its note, or says that it was accepted. */
function DecisionBar({
  cause,
  note,
  kept,
  isSaving,
  onNote,
  onAccept,
  onUndo,
}: {
  cause: Cause;
  note: string;
  kept: readonly string[];
  isSaving: boolean;
  onNote: (note: string) => void;
  onAccept: (note: string) => void;
  onUndo: () => void;
}) {
  if (cause.severity === "error")
    return (
      <p className="review-decision is-error">
        {cause.findings.length === 1
          ? "Fix this before finalizing. It can’t be accepted."
          : "Fix these before finalizing. They can’t be accepted."}
      </p>
    );
  if (cause.state === "accepted")
    return (
      <div className="review-decision is-accepted">
        <CheckIcon />
        <p>
          <b>Accepted.</b> {kept.map(asSentence).join(" ")}
        </p>
        <button
          type="button"
          className="btn"
          aria-disabled={isSaving || undefined}
          onClick={() => {
            if (!isSaving) onUndo();
          }}
        >
          Undo
        </button>
      </div>
    );
  const count = cause.findings.length;
  return (
    <form
      className="review-decision"
      onSubmit={(e) => {
        e.preventDefault();
        if (!isSaving) onAccept(note);
      }}
    >
      <label>
        Note kept with the schedule
        <input
          type="text"
          className="input"
          value={note}
          maxLength={ACCEPT_NOTE_LIMIT}
          onChange={(e) => onNote(e.target.value)}
        />
      </label>
      <button
        type="submit"
        className="btn btn-primary"
        aria-disabled={isSaving || undefined}
      >
        {count > 1 ? `Accept all ${count}` : "Accept"}
      </button>
    </form>
  );
}

/** The last step. Until it can be taken, it says what is in the way. */
function FinalizeButton({
  buttonRef,
  status,
  result,
  problems,
  left,
  hasUnsaved,
  busy,
  disabled,
  onCheck,
  onNext,
  onNotes,
  onFinalize,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  status: Issues["status"];
  result: ValidationResult | null;
  problems: number;
  left: number;
  hasUnsaved: boolean;
  busy: boolean;
  disabled: boolean;
  onCheck: () => void;
  onNext: () => void;
  onNotes: () => void;
  onFinalize: () => void;
}) {
  let label = "Finalize schedule";
  let action: (() => void) | null = onFinalize;
  let isReady = false;
  if (busy) {
    label = "Finalizing…";
    action = null;
  } else if (!result) {
    label = status === "checking" ? "Checking rules…" : "Check the rules first";
    action = status === "checking" ? null : onCheck;
  } else if (problems) {
    label = `${plural(problems, "problem")} to fix first`;
    action = onNext;
  } else if (!result.complete || result.truncated) {
    label = "Recheck before finalizing";
    action = onCheck;
  } else if (left) {
    label = `${left} left before finalizing`;
    action = onNext;
  } else if (hasUnsaved) {
    label = "Unsaved notes first";
    action = onNotes;
  } else isReady = true;
  if (disabled) action = null;
  return (
    <button
      ref={buttonRef}
      type="button"
      className={`btn review-finalize${isReady ? " btn-primary" : " is-waiting"}`}
      aria-disabled={action === null || undefined}
      onClick={() => action?.()}
    >
      {label}
    </button>
  );
}
