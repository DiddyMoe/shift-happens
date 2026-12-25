import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { CheckIcon } from "../components/icons";
import { NotesInput } from "../components/RecordFields";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import {
  type AssignmentIndex,
  employeeLabel,
  positionLabel,
  positionWithSlot,
  shiftClock,
} from "../lib/board";
import {
  isTwoWeekMinimum,
  type RankedCandidate,
} from "../lib/candidateRanking";
import { formatHours, hoursText } from "../lib/duration";
import { exclusionLabels, type GenerationWarning } from "../lib/generation";
import { dayAndTime, dayTitle } from "../lib/handoffWeeks";
import type { Candidates, EditorAction } from "../lib/scheduleEditor";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import type { Assignment } from "../lib/schedules";
import { capitalize, notesError } from "../lib/text";
import { timeOfDayOf } from "../lib/timeOfDay";
import { AssignNames } from "./AssignNames";
import type { ShiftProblem } from "./causes";
import {
  AnalysisDetails,
  CandidateRest,
  DeferredAnalysis,
  Minimum,
} from "./CandidateAnalysis";
import { SwapPicker } from "./SwapPicker";
import type { TwoPersonMove, TwoPersonMoves } from "./useTwoPersonMoves";

const CHECKING_CANDIDATES = "Checking who can work this shift…";

/** Closed until it is asked for. What is inside loads only then. */
function Part({
  title,
  startOpen = false,
  children,
}: {
  title: ReactNode;
  startOpen?: boolean;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(startOpen);
  return (
    <details
      className="as-part"
      open={isOpen}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{title}</summary>
      {isOpen && <div className="as-part-body">{children}</div>}
    </details>
  );
}

/** What the last automatic run counted against everyone for this open shift. */
function openReasons(
  row: Assignment,
  warnings: readonly GenerationWarning[] | undefined,
) {
  if (!row.open_shift || row.assignment_source !== "generated") return [];
  const match = warnings?.find(
    ({ code, context: { slot } }) =>
      code === "open_shift_no_qualifying_candidate" &&
      slot?.schedule_date === row.schedule_date &&
      slot.coverage_item_id === row.coverage_item_id &&
      slot.slot_index === row.coverage_slot_index_snapshot,
  );
  const counts = match?.context.facts?.exclusion_counts;
  if (!counts || typeof counts !== "object" || Array.isArray(counts)) return [];
  return Object.entries(counts)
    .flatMap(([code, count]) =>
      typeof count === "number" && count > 0
        ? {
            code,
            label: exclusionLabels[code] ?? code.replaceAll("_", " "),
            count,
          }
        : [],
    )
    .sort((a, b) => b.count - a.count);
}

/** "Without it they have 24 h, 8 h under their minimum." */
function withoutIt(minimum: Candidates["open"]["source_minimum"]) {
  if (
    !minimum?.complete ||
    minimum.required === null ||
    minimum.shortfall_after <= minimum.shortfall_before
  )
    return null;
  const amount = (n: number) =>
    minimum.metric === "paid_minutes"
      ? formatHours(n)
      : `${n} ${n === 1 ? "shift" : "shifts"}`;
  return `Without it they have ${amount(minimum.after)}${isTwoWeekMinimum(minimum) ? " in two weeks" : ""}, ${amount(minimum.shortfall_after)} under their minimum.`;
}

function Facts({ row, isAdded }: { row: Assignment; isAdded: boolean }) {
  return (
    <dl className="facts">
      <dt>Assigned</dt>
      <dd>
        {row.assigned_employee_id ? (
          employeeLabel(row)
        ) : (
          <span className="tag tag-warn">Open shift</span>
        )}
      </dd>
      <dt>Shift</dt>
      <dd>{row.shift_name_snapshot}</dd>
      <dt>Starts</dt>
      <dd>{dayAndTime(row.actual_start_datetime)}</dd>
      <dt>Ends</dt>
      <dd>{dayAndTime(row.actual_end_datetime)}</dd>
      {row.shift_lunch_minutes_snapshot > 0 && (
        <>
          <dt>Lunch</dt>
          <dd>{formatHours(row.shift_lunch_minutes_snapshot)}, not paid</dd>
        </>
      )}
      <dt>Category</dt>
      <dd>
        {capitalize(row.shift_category_snapshot)} shift
        {row.shift_night_snapshot ? ", counts as a night" : ""}
        {row.shift_recovery_snapshot ? ", recovery" : ""}
      </dd>
      <dt>Placed</dt>
      <dd>
        {row.assignment_source === "manual"
          ? "By hand"
          : row.manually_edited
            ? "By the app, notes or lock changed since"
            : "By the app"}
      </dd>
      <dt>Shift slot</dt>
      <dd>
        {isAdded
          ? "Added to this draft"
          : `${row.coverage_slot_index_snapshot} of ${row.coverage_required_count_snapshot}`}
      </dd>
      <dt>Coverage</dt>
      <dd>
        {row.coverage_template_name_snapshot} (
        {capitalize(row.coverage_day_type_snapshot.replaceAll("_", " "))})
        {row.coverage_item_display_snapshot
          ? ` · ${row.coverage_item_display_snapshot}`
          : ""}
      </dd>
      {row.holiday_id && (
        <>
          <dt>Holiday</dt>
          <dd>
            {row.holiday_name_snapshot}
            {row.holiday_set_snapshot && row.holiday_set_snapshot !== "none"
              ? ` (Set ${row.holiday_set_snapshot.toUpperCase()})`
              : ""}
          </dd>
        </>
      )}
    </dl>
  );
}

/**
 * One shift: who could take it, or who has it and what can be done about that.
 * The board shows the choice before it is saved, see `useAssignFocus`.
 */
export function AssignmentSheet({
  row,
  isSwapping,
  onSwapping,
  problems,
  roster,
  policy,
  savedNotes,
  readOnly,
  disabled,
  busy,
  candidateRead,
  candidateLoading,
  candidateError,
  ranked,
  moves,
  pick,
  chain,
  isChosen,
  onPick,
  onPreview,
  onAssign,
  onApplyDomino,
  onSwap,
  onPreviewSwap,
  onCallOff,
  onNextOpen,
  notes,
  notesDisabled,
  onNotesChange,
  onNotesBlur,
  resultBar,
  noteFailed,
  onEdit,
  onRemove,
  onReload,
  backLabel,
  hideClose,
  onClose,
  generationWarnings,
  onPrevShift,
  onNextShift,
  shiftIndexLabel,
  stepNoun = "shift",
}: {
  row: Assignment;
  /** Lists the shifts to trade places with, not the names. */
  isSwapping: boolean;
  onSwapping: (isSwapping: boolean) => void;
  /** Why the board flags this shift, what needs fixing first. */
  problems: readonly ShiftProblem[];
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  savedNotes: string;
  readOnly: boolean;
  disabled: boolean;
  busy: boolean;
  candidateRead: Candidates | null;
  candidateLoading: boolean;
  candidateError: string;
  /** Everyone but whoever has it, best choice first. Null until the check is
   * back. */
  ranked: readonly RankedCandidate[] | null;
  moves: TwoPersonMoves;
  /** What is marked: a person, or a move of two people. */
  pick: RankedCandidate | null;
  chain: TwoPersonMove | null;
  /** The manager chose it, or the link that opened the panel did. */
  isChosen: boolean;
  /** Takes a person's id, the id of a move of two people, or "". */
  onPick: (id: string) => void;
  onPreview: (id: string) => void;
  /** Every reason against them was on screen. */
  onAssign: (person: RankedCandidate, openNext: boolean) => void;
  onApplyDomino: (chain: TwoPersonMove) => void;
  /** With the codes of the warnings that were on screen. */
  onSwap: (target: Assignment, shown: readonly string[]) => void;
  onPreviewSwap?: ((target: Assignment | null) => void) | undefined;
  onCallOff?: (() => void) | undefined;
  /** Opens the next open shift of the schedule, when there is one. */
  onNextOpen?: (() => void) | undefined;
  notes: string;
  /**
   * Blocks typing in the note. A save in progress does not: the note saves
   * itself while the manager is still typing.
   */
  notesDisabled: boolean;
  onNotesChange: (notes: string) => void;
  /** Focus left the note box for `to`, or left the window when it is null. */
  onNotesBlur: (to: EventTarget | null) => void;
  /** The last edit's result, while this sheet covers the board. */
  resultBar: ReactNode;
  /** The shift note could not be saved. */
  noteFailed: boolean;
  onEdit: (action: EditorAction) => void;
  /** Removes a shift added to the draft. Coverage slots stay. */
  onRemove: () => void;
  onReload: () => void;
  /** "Back to checks", when closing goes there. */
  backLabel?: string | undefined;
  hideClose?: boolean | undefined;
  onClose: () => void;
  generationWarnings?: readonly GenerationWarning[] | undefined;
  onPrevShift?: (() => void) | undefined;
  onNextShift?: (() => void) | undefined;
  shiftIndexLabel?: string | undefined;
  stepNoun?: "open" | "issue" | "shift" | undefined;
}) {
  const focusAfterRender = useFocusAfterRender();
  const holderId = row.assigned_employee_id;
  // An open shift that was just given to someone says so, and asks nothing
  // more until the manager wants to change it.
  const [wasOpen, setWasOpen] = useState(row.open_shift);
  const [firstHolder] = useState(holderId);
  const [changingFrom, setChangingFrom] = useState<string | null>(null);
  if (row.open_shift && (!wasOpen || changingFrom !== null)) {
    setWasOpen(true);
    setChangingFrom(null);
  }
  const canChange = !readOnly && !row.locked;
  const isDone =
    wasOpen &&
    !row.open_shift &&
    canChange &&
    holderId !== firstHolder &&
    holderId !== changingFrom;
  // The other half of a move of two people, to say that both are done.
  const [move, setMove] = useState<TwoPersonMove | null>(null);
  const covered = move && roster.get(move.shiftA.id);
  const second =
    isDone && holderId === move?.empAId
      ? covered?.assigned_employee_id === move.empBId
        ? covered
        : null
      : null;

  const showsSwap = canChange && isSwapping && !isDone;
  const showsNames = canChange && !isSwapping && !isDone;
  // While the same shift is checked again, its last list stays on screen.
  const firstCheck = candidateLoading && !candidateRead;
  useAnnouncement(showsNames && firstCheck ? CHECKING_CANDIDATES : null);

  const notesDirty = notes !== savedNotes;
  const noteInvalid = Boolean(notesError(notes));
  const noteHint = !notesDirty
    ? undefined
    : noteInvalid
      ? "Shorten the shift note first"
      : "Wait until the shift note is saved";
  // Buttons that only have to wait use aria-disabled, so a note that saves
  // by itself does not take keyboard focus from them.
  const waiting = disabled || candidateLoading;
  // Saving trims the note. Until focus leaves the box, keep the space or new
  // line that was just typed.
  const [typedNotes, setTypedNotes] = useState<string | null>(null);
  const shownNotes =
    typedNotes !== null && typedNotes.trim() === notes.trim()
      ? typedNotes
      : notes;

  // Their analysis reports hours, but it doesn't check eligibility.
  const holder = holderId
    ? candidateRead?.candidates.find((c) => c.employee_id === holderId)
    : undefined;
  const leftOpen = openReasons(row, generationWarnings);
  const isAdded = row.coverage_item_id === null;
  const stepLabel =
    stepNoun === "open"
      ? "open shift"
      : stepNoun === "issue"
        ? "flagged shift"
        : "shift";
  const minimumLeft = withoutIt(candidateRead?.open.source_minimum ?? null);

  const actions = !isDone && (
    <div className="as-actions" role="group" aria-label="Change this shift">
      {canChange && !row.open_shift && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={!candidateRead || candidateRead.open.status === "blocked"}
          aria-disabled={waiting || undefined}
          title="Mark open (O)"
          onClick={() => {
            if (!waiting) onEdit({ kind: "open" });
          }}
        >
          Mark open
        </button>
      )}
      {canChange && !isSwapping && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            onSwapping(true);
            onPick("");
            focusAfterRender(() => document.getElementById("swap-title"));
          }}
        >
          Swap…
        </button>
      )}
      {onCallOff && !row.open_shift && (
        <button
          type="button"
          className="btn btn-sm"
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onCallOff();
          }}
        >
          Call-off…
        </button>
      )}
      {canChange && (
        <button
          type="button"
          className="btn btn-sm"
          aria-disabled={disabled || notesDirty || undefined}
          title={noteHint ?? "Lock shift (L)"}
          onClick={() => {
            if (!disabled && !notesDirty) onEdit({ kind: "lock" });
          }}
        >
          Lock
        </button>
      )}
      {canChange && isAdded && (
        <button
          type="button"
          className="btn btn-sm"
          aria-disabled={disabled || notesDirty || undefined}
          title={noteHint}
          onClick={() => {
            if (!disabled && !notesDirty) onRemove();
          }}
        >
          Remove…
        </button>
      )}
    </div>
  );

  return (
    <>
      <div className="as-head">
        <div>
          <h2 id="sheet-title" tabIndex={-1}>
            {positionWithSlot(row)} {timeOfDayOf(row)},{" "}
            {dayTitle(row.schedule_date)}
          </h2>
          <p>
            {shiftClock(row)}, {hoursText(row.shift_paid_minutes_snapshot)} paid
            hours
            {row.locked && <span className="tag">Locked</span>}
            {isAdded && <span className="tag">Added</span>}
          </p>
        </div>
        {!hideClose && (
          <button
            type="button"
            className={`btn btn-quiet btn-sm${backLabel ? "" : " as-close"}`}
            aria-label={backLabel ? undefined : "Close"}
            title={backLabel ? undefined : "Close (Esc)"}
            onClick={onClose}
          >
            {backLabel ?? "✕"}
          </button>
        )}
      </div>

      {resultBar && <div className="sheet-feedback-pin">{resultBar}</div>}

      <div className="sheet-body as-body">
        {isDone ? (
          <div className="as-done">
            <b>
              <CheckIcon /> Filled
            </b>
            <p>
              {second
                ? `${employeeLabel(row)} has ${positionLabel(row)}${
                    second.schedule_date === row.schedule_date
                      ? ""
                      : ` on ${dayTitle(row.schedule_date)}`
                  } and ${employeeLabel(second)} has ${positionLabel(second)} on ${dayTitle(second.schedule_date)}.`
                : `${employeeLabel(row)} works ${positionLabel(row)} on ${dayTitle(row.schedule_date)}.`}
            </p>
            <div className="cluster">
              {onNextOpen && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (!busy) onNextOpen();
                  }}
                >
                  Next open shift
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setChangingFrom(holderId);
                  onSwapping(false);
                  focusAfterRender(() =>
                    document.getElementById("sheet-title"),
                  );
                }}
              >
                Change it
              </button>
            </div>
          </div>
        ) : row.open_shift ? (
          !canChange && <p className="as-lead">This shift is open.</p>
        ) : (
          <p className="as-lead">
            <b>{employeeLabel(row)}</b> works this shift
            {holder
              ? `, ${formatHours(holder.weekly_paid_minutes)} that week`
              : ""}
            .{minimumLeft && ` ${minimumLeft}`}
          </p>
        )}
        {problems.length > 0 && (
          <ul className="as-problems" aria-label="Why this shift is flagged">
            {problems.map(({ id, severity, text }) => (
              <li key={id}>
                <span
                  className={`tag ${severity === "error" ? "tag-danger" : "tag-warn"}`}
                >
                  {severity === "error" ? "To fix" : "To check"}
                </span>
                <span>{text}</span>
              </li>
            ))}
          </ul>
        )}

        {row.locked && !readOnly && (
          <div className="as-locked">
            <p>
              It is locked. Unlock it to reassign someone, swap, mark it open,
              or edit its note.
            </p>
            <button
              type="button"
              className="btn btn-sm"
              aria-disabled={disabled || undefined}
              onClick={() => {
                if (!disabled) onEdit({ kind: "unlock" });
              }}
            >
              Unlock shift
            </button>
          </div>
        )}
        {actions}

        {showsSwap && (
          <section aria-labelledby="swap-title">
            <div className="as-swap-head">
              <h3 id="swap-title" tabIndex={-1}>
                Swap with another shift
              </h3>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                onClick={() => {
                  onPreviewSwap?.(null);
                  onSwapping(false);
                  focusAfterRender(() =>
                    document.getElementById("sheet-title"),
                  );
                }}
              >
                Back to names
              </button>
            </div>
            <SwapPicker
              row={row}
              roster={roster}
              policy={policy}
              disabled={disabled}
              onSwap={onSwap}
              onPreviewSwap={onPreviewSwap}
            />
          </section>
        )}
        {showsNames && (
          <>
            {!row.open_shift && <h3>Give it to someone else</h3>}
            {firstCheck && <p className="as-lead">{CHECKING_CANDIDATES}</p>}
            {candidateError && (
              <LoadError message={candidateError} onRetry={onReload} />
            )}
            {ranked &&
              (ranked.length ? (
                <AssignNames
                  row={row}
                  ranked={ranked}
                  moves={moves}
                  pick={pick}
                  chain={chain}
                  isChosen={isChosen}
                  roster={roster}
                  policy={policy}
                  waiting={waiting}
                  onReload={onReload}
                  onPick={onPick}
                  onPreview={onPreview}
                  onAssign={(person) => onAssign(person, false)}
                  onApplyDomino={(next) => {
                    setMove(next);
                    onApplyDomino(next);
                  }}
                />
              ) : holder ? (
                <p className="as-lead">No other active employees.</p>
              ) : (
                <p className="as-lead">
                  No active employees. Add staff in{" "}
                  <Link to="/employees">People</Link>.
                </p>
              ))}
          </>
        )}
        {showsNames && candidateRead && pick && (
          <Part title={`${pick.name}’s rest, hours and rules`}>
            <CandidateRest
              id={pick.employeeId}
              row={row}
              roster={roster}
              policy={policy}
            />
            {!pick.candidate.details_deferred ? (
              <AnalysisDetails value={pick.candidate} />
            ) : candidateLoading ? (
              <p className="status-line">Loading rule details…</p>
            ) : (
              <DeferredAnalysis
                list={candidateRead}
                candidate={pick.candidate}
                onReload={onReload}
              />
            )}
          </Part>
        )}
        {holder && (
          <Part title={`${employeeLabel(row)}’s rest, hours and rules`}>
            <CandidateRest
              id={holder.employee_id}
              row={row}
              roster={roster}
              policy={policy}
            />
            <AnalysisDetails value={holder} />
            {candidateRead?.open.source_minimum && (
              <Minimum value={candidateRead.open.source_minimum} source />
            )}
          </Part>
        )}
        {leftOpen.length > 0 && (
          <Part title="Why auto-scheduling left this open">
            <ul className="as-counts">
              {leftOpen.map((item) => (
                <li key={item.code}>
                  <span>{item.label}</span>
                  <span>{item.count} staff</span>
                </li>
              ))}
            </ul>
          </Part>
        )}
        <Part title="Shift details">
          <Facts row={row} isAdded={isAdded} />
        </Part>

        {readOnly ? (
          notes.trim() && (
            <Part title="Shift notes" startOpen>
              <p className="literal-text">{notes}</p>
            </Part>
          )
        ) : (
          <div
            className="as-notes"
            onBlur={(event) => {
              setTypedNotes(null);
              onNotesBlur(event.relatedTarget);
            }}
          >
            <div className="as-notes-head">
              <h3>Shift notes</h3>
              <div className="cluster" style={{ gap: 6 }}>
                {notesDirty && !noteInvalid && !row.locked && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={notesDisabled}
                    onClick={() => {
                      setTypedNotes(null);
                      onNotesBlur(null);
                    }}
                  >
                    Save note
                  </button>
                )}
                <span
                  className={!notesDirty && savedNotes ? "is-saved" : undefined}
                  aria-live="polite"
                >
                  {row.locked
                    ? notesDirty
                      ? "Unlock to save"
                      : "Locked"
                    : noteInvalid
                      ? "Too long to save"
                      : notesDirty
                        ? !busy && noteFailed
                          ? "Not saved"
                          : "Unsaved"
                        : savedNotes
                          ? "✓ Saved · Ctrl+Z to undo"
                          : "Auto-saves"}
                </span>
              </div>
            </div>
            <NotesInput
              label="Shift notes"
              rows={2}
              value={shownNotes}
              disabled={notesDisabled || row.locked}
              onChange={(text) => {
                setTypedNotes(text);
                onNotesChange(text);
              }}
            />
          </div>
        )}
      </div>

      {shiftIndexLabel && (
        <div className="as-foot">
          <div
            className="dock-stepper"
            role="group"
            aria-label={`Step ${stepLabel}s`}
          >
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (!busy) onPrevShift?.();
              }}
              disabled={!onPrevShift}
              aria-disabled={busy || undefined}
              aria-label={`Previous ${stepLabel}`}
              title={`Previous ${stepLabel}`}
            >
              ‹
            </button>
            <span>
              {capitalize(stepLabel)} {shiftIndexLabel}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (!busy) onNextShift?.();
              }}
              disabled={!onNextShift}
              aria-disabled={busy || undefined}
              aria-label={`Next ${stepLabel}`}
              title={`Next ${stepLabel}`}
            >
              ›
            </button>
          </div>
          {showsNames && pick && pick.tone !== "off" && onNextShift && (
            <button
              type="button"
              className="btn btn-sm"
              aria-disabled={waiting || notesDirty || undefined}
              title={noteHint}
              aria-label={`Assign ${pick.name} and open next ${stepLabel}`}
              onClick={(event) => {
                if (!waiting && !notesDirty && event.detail <= 1)
                  onAssign(pick, true);
              }}
            >
              Assign {pick.name}, next ›
            </button>
          )}
        </div>
      )}
    </>
  );
}
