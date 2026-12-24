import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LoadingLine } from "../components/LoadingLine";
import { UndoIcon } from "../components/icons";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useAnnouncement } from "../lib/announce";
import { isOpen, positionWithSlot } from "../lib/board";
import {
  exclusionLabels,
  rebuildReasonLabels,
  type GenerationResult,
  type RebuildChange,
  type RebuildProblem,
  type RebuildResult,
} from "../lib/generation";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import { RecordFeedback } from "../RecordControls";
import { dayTitle } from "../lib/handoffWeeks";
import { BuildNotes } from "./BuildNotes";
import type { DraftPlan } from "./useDraftPlan";

const MOST_LINES = 100;
const heading = () => document.getElementById("draft-locks");

const rulesOf = (exclusions: readonly string[]) =>
  exclusions.map((code) => exclusionLabels[code] ?? code.replaceAll("_", " "));

/** What a rebuild did, in one line. */
function rebuiltWords(result: RebuildResult): string {
  if (result.changed_count === 0)
    return result.kept_previous
      ? "The new plan was not better, so nothing changed."
      : "Nothing had to change.";
  const { changes } = result;
  const filled = changes.filter((c) => c.before_employee_id === null).length;
  const moved = result.changed_count - filled;
  return [
    moved > 0 && `${plural(moved, "shift")} moved to someone else`,
    filled > 0 && `${plural(filled, "open shift")} filled`,
  ]
    .filter(Boolean)
    .join(", ")
    .concat(".");
}

function Lines<T extends { readonly assignment_id: string }>({
  items,
  children,
}: {
  items: readonly T[];
  children: (item: T) => ReactNode;
}) {
  return (
    <ul className="ruled-list draft-lines">
      {items.slice(0, MOST_LINES).map((item) => (
        <li key={item.assignment_id}>{children(item)}</li>
      ))}
      {items.length > MOST_LINES && (
        <li>
          {plural(items.length - MOST_LINES, "more shift")} not listed here.
        </li>
      )}
    </ul>
  );
}

/** Shifts a rebuild may well change against the manager's wish. */
function NotLocked({
  shifts,
  one,
  many,
  label,
  onLock,
}: {
  shifts: readonly Assignment[];
  one: string;
  many: string;
  label: string;
  onLock: (shifts: readonly Assignment[]) => void;
}) {
  if (shifts.length === 0) return null;
  return (
    <div className="notice notice-warn">
      <p>
        {plural(shifts.length, one, many)}. Rebuilding can change{" "}
        {shifts.length === 1 ? "it" : "them"} too.
      </p>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => onLock(shifts)}
      >
        {label}
      </button>
    </div>
  );
}

/** The locked shifts, and rebuilding everything around them. */
export function LockPanel({
  plan,
  built,
  first,
  today,
  issuesHref,
}: {
  plan: DraftPlan;
  /** Set when the draft was built on this page. */
  built: GenerationResult | null;
  /** The draft is as it was built. */
  first: boolean;
  today: string;
  issuesHref: string;
}) {
  const { roster, rebuilt, undo, feedback } = plan;
  const focusAfterRender = useFocusAfterRender();
  const [notesOpen, setNotesOpen] = useState(false);
  const counts = useMemo(() => {
    const rows = roster?.rows ?? [];
    return {
      total: rows.length,
      open: rows.filter(isOpen).length,
      locked: rows.filter((row) => row.locked).length,
      past: rows.filter((row) => !row.locked && row.schedule_date < today),
      // Not the open ones: locking those would keep them open.
      byHand: rows.filter(
        (row) =>
          !row.locked &&
          !isOpen(row) &&
          row.schedule_date >= today &&
          row.assignment_source === "manual",
      ),
    };
  }, [roster, today]);
  const byId = useMemo(
    () => new Map(roster?.rows.map((row) => [row.id, row])),
    [roster],
  );
  const open = plan.reading && rebuilt ? rebuilt.open_after : counts.open;
  const filled = `${counts.total - open}/${counts.total} filled.`;
  const said = rebuilt ? rebuiltWords(rebuilt) : null;
  useAnnouncement(said && `${said} ${filled}`, "polite", rebuilt);
  // A failure is shown, and read aloud, by its own notice.
  useAnnouncement(
    feedback?.failed ? null : feedback?.message,
    "polite",
    feedback,
  );
  // The last step undone takes the button, and the focus on it, along.
  const canUndo = undo !== null;
  const couldUndo = useRef(false);
  useEffect(() => {
    if (
      couldUndo.current &&
      !canUndo &&
      document.activeElement === document.body
    )
      heading()?.focus();
    couldUndo.current = canUndo;
  }, [canUndo]);
  if (!roster) return null;

  const rest = counts.total - counts.locked;
  // Nothing to rebuild, or something has to finish first.
  const still = rest === 0 || plan.busy;
  const noted = rebuilt?.changes.filter((change) => change.has_note) ?? [];
  const notes = rebuilt ?? built;
  /** As on the board, which tells people with the same name apart. */
  const nameOf = (id: string | null, sent: string | null) =>
    roster.employeeNames.get(id ?? "") ?? sent;

  function lockAll(shifts: readonly Assignment[]) {
    plan.lockAll(shifts);
    focusAfterRender(heading);
  }

  function where(item: RebuildChange | RebuildProblem) {
    const shift = byId.get(item.assignment_id);
    return (
      <b>
        {dayTitle(item.schedule_date)}
        {shift && ` ${positionWithSlot(shift)}`}
      </b>
    );
  }
  return (
    <section className="draft-locks" aria-labelledby="draft-locks">
      <h2 id="draft-locks" tabIndex={-1}>
        {counts.locked === 0
          ? "No shifts locked"
          : `${plural(counts.locked, "shift")} locked`}
      </h2>
      <p>Click a shift to keep it. Rebuilding changes only the rest.</p>
      <NotLocked
        shifts={counts.past}
        one="unlocked shift is before today"
        many="unlocked shifts are before today"
        label="Lock past shifts"
        onLock={lockAll}
      />
      <NotLocked
        shifts={counts.byHand}
        one="shift placed by hand is not locked"
        many="shifts placed by hand are not locked"
        label={`Lock ${counts.byHand.length === 1 ? "it" : "them"}`}
        onLock={lockAll}
      />
      <button
        type="button"
        className="btn btn-primary draft-rebuild"
        aria-disabled={still}
        onClick={() => {
          if (!still) plan.rebuild();
        }}
      >
        <UndoIcon />
        {rest === 0
          ? counts.total > 0
            ? "Every shift is locked"
            : "No shifts to rebuild"
          : counts.locked === 0
            ? `Rebuild all ${plural(rest, "shift")}`
            : `Rebuild the other ${rest}`}
      </button>
      <RecordFeedback
        feedback={feedback}
        busy={plan.busy}
        onReload={plan.reload}
        reloadLabel="Reload the draft"
        errorsOnly
      />
      {plan.rebuilding ? (
        <LoadingLine text="Rebuilding…" />
      ) : (
        <p className="draft-result">
          {plan.changed.size > 0 && (
            <span className="draft-swatch" aria-hidden="true" />
          )}
          <span>
            {said && `${said} `}
            {plan.note && `${plan.note} `}
            {filled}
            {!said && first && " First version."}
          </span>
        </p>
      )}
      {rebuilt && noted.length > 0 && (
        <p className="draft-result">
          {plural(
            noted.length,
            "changed shift has a note",
            "changed shifts have notes",
          )}
          . Read {noted.length === 1 ? "it" : "them"} under What changed.
        </p>
      )}
      <div className="cluster">
        {undo && (
          <button
            type="button"
            className="btn btn-sm"
            title={plan.undoes ? `Undo: ${plan.undoes}` : undefined}
            aria-label={plan.undoes ? `Undo: ${plan.undoes}` : undefined}
            aria-disabled={plan.busy}
            onClick={() => {
              if (plan.busy) return;
              plan.takeBack();
            }}
          >
            Undo
          </button>
        )}
        {notes && notes.total_warning_count > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            aria-haspopup="dialog"
            onClick={() => setNotesOpen(true)}
          >
            {plural(notes.total_warning_count, "note")} from building
          </button>
        )}
      </div>
      {rebuilt && rebuilt.changes.length > 0 && (
        <details className="draft-more">
          <summary>What changed ({rebuilt.changes.length})</summary>
          <Lines items={rebuilt.changes}>
            {(change) => (
              <>
                {where(change)}
                <span>
                  {nameOf(
                    change.before_employee_id,
                    change.before_employee_name,
                  ) ?? "Open"}{" "}
                  →{" "}
                  {nameOf(change.after_employee_id, change.after_employee_name)}
                </span>
                {rebuildReasonLabels[change.reason] && (
                  <small>
                    {rebuildReasonLabels[change.reason]}
                    {change.exclusions.length > 0 &&
                      `: ${rulesOf(change.exclusions).join(", ")}`}
                  </small>
                )}
                {change.has_note && (
                  <small>
                    Note: {byId.get(change.assignment_id)?.notes ?? "kept"}
                  </small>
                )}
              </>
            )}
          </Lines>
        </details>
      )}
      {rebuilt && rebuilt.problems.length > 0 && (
        <details className="draft-more">
          <summary>
            {plural(
              rebuilt.problems.length,
              "shift still breaks a rule",
              "shifts still break a rule",
            )}
          </summary>
          <Lines items={rebuilt.problems}>
            {(problem) => (
              <>
                {where(problem)}
                <span>
                  {nameOf(problem.employee_id, problem.employee_name) ??
                    "Nobody"}
                </span>
                <small>
                  {[
                    ...(problem.inactive ? ["No longer active"] : []),
                    ...rulesOf(problem.exclusions),
                  ].join(", ")}
                  .{" "}
                  {problem.locked
                    ? "Left alone because it is locked."
                    : rebuilt.kept_previous
                      ? "Left as it was."
                      : "Nobody else can take it."}
                </small>
              </>
            )}
          </Lines>
        </details>
      )}
      {notes && notesOpen && (
        <BuildNotes
          built={notes}
          issuesHref={issuesHref}
          onClose={() => setNotesOpen(false)}
        />
      )}
    </section>
  );
}
