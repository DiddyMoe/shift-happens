import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { Link } from "react-router";
import { useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import { trapDialogFocus } from "../lib/dialogFocus";
import type { Feedback } from "../lib/recordFeedback";
import { hoursChange, type RankedCandidate } from "../lib/candidateRanking";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import { validationCodeLabel, type ValidationResult } from "../lib/validation";
import { HowItWorks, LoadError, RecordFeedback } from "../RecordControls";
import type { BoardFocus } from "./boardFocus";
import {
  CauseActions,
  FindingList,
  ShortHours,
  type OpenFinding,
} from "./CauseParts";
import { fetchReadyQuickCovers } from "./quickCovers";
import {
  causeFocus,
  causeKey,
  causeLink,
  causeNames,
  causeNotes,
  causeText,
  findCause,
  firstCause,
  groupCauses,
  reopenedNote,
  saysEverything,
  shiftChip,
  type Cause,
  type CauseNames,
} from "./causes";
import { Shortfalls } from "./Shortfalls";
import type { Issues } from "./useIssues";

const clock = (value: Date) =>
  `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;

/** Causes with more findings than this show the first few. */
const LISTED = 6;
const FIRST_FEW = 5;
/** Open shifts shown as chips until all are asked for. */
const FIRST_CHIPS = 24;
const noNames: ReadonlyMap<string, string> = new Map();
const noCauses: readonly Cause[] = [];

export interface IssueView {
  /** The open cause. Null when all are closed; unset picks the first. */
  readonly cause?: string | null | undefined;
  /** Every finding of the open cause is listed. */
  readonly isListed: boolean;
  readonly page: number;
}

/**
 * What the rule check found, read by cause. It sits beside the board, or in a
 * drawer over it in a narrow window.
 */
export function IssuesPanel({
  schedule,
  roster,
  policy,
  returnFocus,
  view,
  onViewChange,
  typedNotes,
  onTypedNotesChange,
  dialogRef,
  docked = false,
  canClose,
  issues,
  onBoardFocus,
  onOpenAssignment,
  onQuickAssign,
  disabled,
  feedback,
  busy,
  onReload,
  onClose,
}: {
  schedule: Schedule | null;
  roster: AssignmentIndex | undefined;
  policy: SchedulingPolicy | undefined;
  returnFocus: string | null;
  view: IssueView;
  onViewChange: (view: IssueView) => void;
  /** Notes not accepted yet, by `causeKey`. A blank one has its field open. */
  typedNotes: ReadonlyMap<string, string>;
  onTypedNotesChange: Dispatch<SetStateAction<ReadonlyMap<string, string>>>;
  dialogRef?: RefObject<HTMLDialogElement | null> | undefined;
  docked?: boolean | undefined;
  /** False where the frame around a docked panel has its own close button. */
  canClose: boolean;
  issues: Issues;
  /** Lights a cause on the board, or puts the board back. Must be stable. */
  onBoardFocus: (focus: BoardFocus | null) => void;
  /** `returnTo` names the control to focus when the panel opens again. */
  onOpenAssignment: OpenFinding;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
  /** No shift can be opened or assigned right now. */
  disabled: boolean;
  /** Set when this is a modal drawer, which covers the workspace's message. */
  feedback: Feedback | null;
  busy: boolean;
  onReload: () => void;
  onClose: () => void;
}) {
  const { result, status, error, checkedAt, counts, accepts } = issues;
  const { accepted } = accepts;
  const panelId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const isEditable = schedule?.status === "draft" && !schedule.archived_at;
  const names = useMemo(() => causeNames(roster), [roster]);
  const causes = useMemo(
    () => (result ? groupCauses(result, accepted) : noCauses),
    [result, accepted],
  );
  const openCause =
    view.cause === null
      ? undefined
      : (view.cause !== undefined && findCause(causes, view.cause)) ||
        firstCause(causes);

  // The board sits behind the drawer, so only a docked panel lights it.
  const focus = useMemo(
    () => (docked && openCause ? causeFocus(openCause) : null),
    [docked, openCause],
  );
  useEffect(() => onBoardFocus(focus), [focus, onBoardFocus]);
  useEffect(() => () => onBoardFocus(null), [onBoardFocus]);

  // A saved change drops the result, and the pressed button with it.
  const wasInside = useRef(false);
  const keepFocus = useEffectEvent(() => {
    if (wasInside.current && document.activeElement === document.body)
      title.current?.focus();
    wasInside.current = false;
  });
  useEffect(() => {
    if (!result) keepFocus();
  }, [result]);

  // Each check's counts are announced once. "Checking…" is not: a check
  // follows every edit, and the edit announces itself.
  useAnnouncement(
    result && counts
      ? `Rule check: ${counts.toFix} to fix, ${counts.toCheck} to check, ${plural(counts.open, "open shift")}.${
          result.complete
            ? ""
            : " The check could not finish, so finalizing is paused until you recheck."
        }`
      : null,
    "polite",
    result,
  );

  const total = result?.findings.length ?? 0;
  const heading = !result
    ? "Schedule check"
    : total > 0
      ? `${plural(total, "finding")}, ${plural(new Set(causes.map((cause) => causeKey(cause.id))).size, "cause")}`
      : result.complete
        ? "Nothing to check"
        : "Not fully checked";
  const [severityFilter, setSeverityFilter] = useState<
    "all" | "error" | "warning" | "accepted"
  >("all");
  const isChecking = status === "checking";
  const active = causes.filter((cause) => cause.state !== "accepted");
  const done = causes.filter((cause) => cause.state === "accepted");
  const blockerCauses = active.filter((c) => c.severity === "error");
  const warningCauses = active.filter((c) => c.severity !== "error");
  const shownActive =
    severityFilter === "accepted"
      ? []
      : severityFilter === "error"
        ? blockerCauses
        : severityFilter === "warning"
          ? warningCauses
          : active;
  const shownDone =
    severityFilter === "error" || severityFilter === "warning" ? [] : done;

  function section(cause: Cause) {
    if (!result) return null;
    const isOpen = cause === openCause;
    const bodyId = `${panelId}-${cause.id}`;
    const { title, lead } = causeText(cause, result, names);
    return (
      <section key={cause.id} className={`cause${isOpen ? " is-open" : ""}`}>
        <h3>
          <button
            type="button"
            className="cause-head"
            aria-expanded={isOpen}
            aria-controls={isOpen ? bodyId : undefined}
            onClick={() =>
              onViewChange({
                cause: isOpen ? null : cause.id,
                isListed: false,
                page: 0,
              })
            }
          >
            <span className="cause-title">{title}</span>
            <CauseBadge cause={cause} />
          </button>
        </h3>
        {isOpen && (
          <div id={bodyId} className="cause-body">
            {body(cause, lead, result)}
          </div>
        )}
      </section>
    );
  }

  function body(cause: Cause, lead: string, result: ValidationResult) {
    const { findings, kind } = cause;
    const n = findings.length;
    const open: OpenFinding = (returnTo, ...rest) => {
      // Come back to this cause, also when it was only open by default.
      onViewChange({ ...view, cause: cause.id });
      onOpenAssignment(returnTo, ...rest);
    };
    const isGroup = kind === "open" || kind === "hours";
    const isLong = n > LISTED;
    const list = (visible = findings) => (
      <FindingList
        findings={visible}
        names={names}
        roster={roster}
        schedule={schedule}
        page={view.page}
        onPage={(page) => onViewChange({ ...view, cause: cause.id, page })}
        hasText={!saysEverything(cause)}
        disabled={disabled}
        policy={policy}
        onOpen={open}
        onQuickAssign={onQuickAssign}
      />
    );
    const toggleList = (
      <button
        type="button"
        className="btn-link cause-more"
        aria-expanded={view.isListed}
        onClick={() =>
          onViewChange({
            cause: cause.id,
            isListed: !view.isListed,
            page: 0,
          })
        }
      >
        {isGroup
          ? kind === "open"
            ? `Each open shift (${n})`
            : `Each finding (${n})`
          : view.isListed
            ? "Show fewer"
            : `Show all ${n}`}
      </button>
    );
    const firstOpen =
      kind === "open"
        ? findings.find(({ assignment_id: id }) => names.shift(id)?.open_shift)
        : undefined;
    const link = causeLink(cause);
    const notes = causeNotes(cause, accepted);
    return (
      <>
        {lead && <p>{kind === "hours" ? <Figures text={lead} /> : lead}</p>}
        {notes.map((note) => (
          <p key={note} className="cause-kept-note">
            <span className="visually-hidden">Note: </span>
            {note}
          </p>
        ))}
        {kind === "open" && (
          <OpenShiftChips
            cause={cause}
            names={names}
            schedule={schedule}
            roster={roster}
            policy={policy}
            returnFocus={returnFocus}
            disabled={disabled}
            onOpen={open}
            onQuickAssign={isEditable ? onQuickAssign : undefined}
          />
        )}
        {kind === "hours" && <ShortHours cause={cause} names={names} />}
        {isGroup ? (
          <>
            {toggleList}
            {view.isListed && list()}
          </>
        ) : (
          <>
            {list(
              isLong && !view.isListed
                ? findings.slice(0, FIRST_FEW)
                : findings,
            )}
            {isLong && toggleList}
          </>
        )}
        {(kind === "hours" || kind === "shift-count") &&
          isEditable &&
          !!roster?.openRows.length && (
            <OpenShiftsThatFit
              isInitiallyOpen={returnFocus?.startsWith("minimum:") ?? false}
            >
              <Shortfalls
                shortfalls={findings}
                schedule={schedule}
                assignments={roster.openRows}
                returnFocus={returnFocus}
                result={result}
                employeeNames={roster.employeeNames ?? noNames}
                disabled={disabled}
                onOpenAssignment={open}
              />
            </OpenShiftsThatFit>
          )}
        <CauseActions
          isAccepted={cause.state === "accepted"}
          isSaving={accepts.isAccepting}
          canAccept={
            isEditable &&
            cause.severity === "warning" &&
            cause.state !== "explained"
          }
          note={typedNotes.get(causeKey(cause.id)) ?? null}
          onNote={(note) => keepNote(cause, () => note)}
          label={kind === "hours" ? "Accept for this schedule" : "Accept"}
          onAccept={(note) => settle(cause, note)}
          onUndo={() => settle(cause, null)}
        >
          {isEditable && firstOpen?.assignment_id && (
            <button
              type="button"
              className="btn"
              data-finding-id="fill"
              aria-disabled={disabled || undefined}
              onClick={() => {
                if (!disabled && firstOpen.assignment_id)
                  open("fill", firstOpen.assignment_id);
              }}
            >
              Fill {n === 1 ? "it" : "them"}
            </button>
          )}
          {isEditable && link && cause.state === "open" && (
            <Link className="btn" to={link.to}>
              {link.label}
            </Link>
          )}
        </CauseActions>
      </>
    );
  }

  /** Null closes the note's field. */
  function keepNote(
    cause: Cause,
    next: (typed: string | undefined) => string | null,
  ) {
    const key = causeKey(cause.id);
    onTypedNotesChange((typed) => {
      const note = next(typed.get(key));
      const notes = new Map(typed);
      if (note === null) notes.delete(key);
      else notes.set(key, note);
      return notes;
    });
  }

  /** Accepts the cause, or with no note at all opens it again. */
  function settle(cause: Cause, note: string | null) {
    const saved =
      note === null
        ? accepts.undoAccept(cause.findings)
        : accepts.accept(cause.findings, note);
    // The cause moves between the groups with the button that was pressed.
    onViewChange({ ...view, cause: cause.id });
    void saved.then((isSaved) => {
      if (!isSaved) return;
      actionToFocus.current = true;
      // Opening it again deletes the notes kept with it, so its field gets them.
      keepNote(cause, (typed) =>
        note === null ? reopenedNote(cause, accepted, typed) || null : null,
      );
    });
  }
  const actionToFocus = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const focusAction = useEffectEvent(() => {
    if (!actionToFocus.current) return;
    actionToFocus.current = false;
    (
      root.current?.querySelector<HTMLElement>("[data-cause-action]") ??
      title.current
    )?.focus();
  });
  useEffect(() => focusAction(), [accepts.isAccepting, accepted]);

  const inner = (
    <div className="cause-panel" ref={root}>
      <header>
        <div>
          <h2 id="issues-title" tabIndex={-1} ref={title}>
            {heading}
          </h2>
          <p className="fine-print">
            {isChecking
              ? "Checking your rules…"
              : checkedAt && result
                ? `Checked ${clock(checkedAt)}`
                : "Not checked yet"}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          aria-disabled={isChecking || undefined}
          onClick={() => {
            if (!isChecking) void issues.run();
          }}
        >
          Recheck
        </button>
        {(canClose || !docked) && (
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            aria-label="Close"
            title="Close (Esc)"
            onClick={docked ? onClose : () => dialogRef?.current?.close()}
          >
            ✕
          </button>
        )}
      </header>

      {feedback && (
        <div className="sheet-feedback-pin">
          <RecordFeedback
            feedback={feedback}
            busy={busy}
            onReload={onReload}
            reloadLabel="Reload schedule"
          />
        </div>
      )}

      <div
        className="cause-scroll"
        onFocus={() => {
          wasInside.current = true;
        }}
        onBlur={(e) => {
          if (e.relatedTarget) wasInside.current = false;
        }}
      >
        <div className="cause-messages">
          {accepts.acceptError && (
            <p className="notice notice-error" role="alert">
              {accepts.acceptError}
            </p>
          )}
          {status === "failed" && (
            <LoadError message={error} onRetry={() => void issues.run()} />
          )}
          {status === "idle" && (
            <>
              <p className="muted">
                Schedules with more than 5,000 shifts are checked when you ask,
                so editing stays fast.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  title.current?.focus();
                  void issues.run();
                }}
              >
                Check rules now
              </button>
            </>
          )}
          {result && !result.complete && (
            <p className="notice notice-error">
              The check could not finish, so finalizing is paused until you
              recheck.
            </p>
          )}
          {result?.truncated && (
            <p className="fine-print">
              There is more than this list can hold. Fix some of these, then
              recheck.
            </p>
          )}
          {result?.complete && total === 0 && (
            <p className="notice notice-success">
              No errors or warnings found.
              {isEditable && " This schedule is ready to finalize."}
            </p>
          )}
        </div>

        {causes.length > 0 && (
          <div
            className="cause-filter-bar"
            role="group"
            aria-label="Filter schedule findings"
          >
            {(
              [
                ["all", `All (${causes.length})`],
                ["error", `Blockers (${blockerCauses.length})`],
                ["warning", `Warnings (${warningCauses.length})`],
                ["accepted", `Accepted (${done.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="cause-filter-pill"
                aria-pressed={severityFilter === key}
                onClick={() => setSeverityFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {shownActive.map(section)}
        {shownDone.length > 0 && (
          <>
            {severityFilter !== "accepted" && (
              <h3 className="cause-group">Accepted</h3>
            )}
            {shownDone.map(section)}
          </>
        )}
        {causes.length > 0 &&
          shownActive.length === 0 &&
          shownDone.length === 0 && (
            <p className="cause-filter-empty fine-print">
              No findings match this filter.
            </p>
          )}

        <details className="cause-guide">
          <summary>Rule guide</summary>
          <p className="field-help">
            Problems must be fixed before you finalize. You can accept a warning
            here or while you review.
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
                  <p>{c.message}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Run a check to see every rule it uses.</p>
          )}
          <HowItWorks label="How schedule checks work">
            <p>
              A check never changes your schedule. It runs again after each
              edit, and after a change to your settings or to a person’s rules.
              Totals count only this schedule.
            </p>
            <p>
              Overlap, rest and days in a row look at the dates inside this
              schedule. Minimums count full periods only. Maximums and overtime
              count every period. Paid hours use the scheduled clock times, also
              when the clocks change.
            </p>
          </HowItWorks>
        </details>
      </div>
    </div>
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

function CauseBadge({ cause }: { cause: Cause }) {
  if (cause.state === "explained")
    return <span className="cause-chip">No action</span>;
  if (cause.state === "accepted")
    return <span className="cause-chip is-ok">Accepted</span>;
  return (
    <>
      {cause.severity === "error" && (
        <span className="tag tag-danger">To fix</span>
      )}
      <span
        className={`cause-count${cause.severity === "error" ? " is-error" : ""}`}
      >
        {cause.findings.length}
        <span className="visually-hidden">
          {cause.findings.length === 1 ? " finding" : " findings"}
        </span>
      </span>
    </>
  );
}

/** Sets the two totals, the first hours in the sentence, in bold. */
function Figures({ text }: { text: string }) {
  return text
    .split(/([\d.,]*\d h\b)/u)
    .map((part, index) =>
      index === 1 || index === 3 ? <strong key={index}>{part}</strong> : part,
    );
}

/** Each open shift as a chip with optional inline 1-click QuickAssign. */
function OpenShiftChips({
  cause: { findings },
  names,
  schedule,
  roster,
  policy,
  returnFocus,
  disabled,
  onOpen,
  onQuickAssign,
}: {
  cause: Cause;
  names: CauseNames;
  schedule: Schedule | null;
  roster: AssignmentIndex | undefined;
  policy: SchedulingPolicy | undefined;
  returnFocus: string | null;
  disabled: boolean;
  onOpen: OpenFinding;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
}) {
  const chips = findings.flatMap((f) => {
    const row = names.shift(f.assignment_id);
    return row ? [{ id: `chip:${f.id}`, row }] : [];
  });
  const [showsAll, setShowsAll] = useState(
    () => chips.findIndex(({ id }) => id === returnFocus) >= FIRST_CHIPS,
  );
  const [pickedChip, setPickedChip] = useState<{
    id: string;
    row: Assignment;
  } | null>(null);
  const [quickLoading, setQuickLoading] = useState(false);
  const [quickCovers, setQuickCovers] = useState<
    readonly RankedCandidate[] | null
  >(null);
  const requestRef = useRef(0);

  async function inspectChip(chip: { id: string; row: Assignment }) {
    if (!onQuickAssign || !schedule || !roster || !policy || chip.row.locked) {
      onOpen(chip.id, chip.row.id);
      return;
    }
    if (pickedChip?.row.id === chip.row.id) {
      onOpen(chip.id, chip.row.id);
      return;
    }
    const req = ++requestRef.current;
    setPickedChip(chip);
    setQuickLoading(true);
    setQuickCovers(null);
    try {
      const top3 = await fetchReadyQuickCovers(
        schedule.id,
        chip.row,
        roster,
        policy,
      );
      if (req !== requestRef.current) return;
      setQuickCovers(top3);
    } catch {
      if (req === requestRef.current) setQuickCovers([]);
    } finally {
      if (req === requestRef.current) setQuickLoading(false);
    }
  }

  return (
    <>
      {pickedChip && onQuickAssign && (
        <div
          className="cause-quickfix is-anchored"
          role="group"
          aria-label={`Quick fill for ${shiftChip(pickedChip.row)}`}
        >
          <div className="cause-quickfix-head">
            <strong>{shiftChip(pickedChip.row)}</strong>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              aria-label="Dismiss quick fill"
              onClick={() => {
                requestRef.current += 1;
                setPickedChip(null);
              }}
            >
              ✕
            </button>
          </div>
          <div className="cause-quickfix-actions">
            {quickLoading && (
              <span className="fine-print">Checking clean covers…</span>
            )}
            {!quickLoading && quickCovers && quickCovers.length > 0 && (
              <>
                {quickCovers.map((c) => (
                  <button
                    key={c.employeeId}
                    type="button"
                    className="btn btn-sm btn-primary"
                    aria-disabled={disabled || undefined}
                    onClick={() => {
                      if (!disabled) {
                        onQuickAssign(pickedChip.row, c.employeeId);
                        setPickedChip(null);
                      }
                    }}
                  >
                    Assign {c.name} ({hoursChange(c)})
                  </button>
                ))}
              </>
            )}
            {!quickLoading && quickCovers && quickCovers.length === 0 && (
              <span className="fine-print">No clean cover found.</span>
            )}
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => onOpen(pickedChip.id, pickedChip.row.id)}
            >
              All options →
            </button>
          </div>
        </div>
      )}
      <p className="cause-chips">
        {(showsAll ? chips : chips.slice(0, FIRST_CHIPS)).map((chip) => {
          const isPicked = pickedChip?.row.id === chip.row.id;
          return (
            <button
              key={chip.id}
              type="button"
              className={`tod-chip is-open${isPicked ? " is-picked" : ""}`}
              data-finding-id={chip.id}
              aria-pressed={onQuickAssign ? isPicked : undefined}
              aria-disabled={disabled || undefined}
              onClick={() => {
                if (!disabled) void inspectChip(chip);
              }}
            >
              {shiftChip(chip.row)}
            </button>
          );
        })}
      </p>
      {chips.length > FIRST_CHIPS && (
        <button
          type="button"
          className="btn-link cause-more"
          aria-expanded={showsAll}
          onClick={() => setShowsAll(!showsAll)}
        >
          {showsAll ? "Show fewer" : `Show all ${chips.length} shifts`}
        </button>
      )}
    </>
  );
}

function OpenShiftsThatFit({
  isInitiallyOpen,
  children,
}: {
  isInitiallyOpen: boolean;
  children: ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(isInitiallyOpen);
  return (
    <>
      <button
        type="button"
        className="btn-link cause-more"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        Find open shifts that fit
      </button>
      {isOpen && children}
    </>
  );
}
