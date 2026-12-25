import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { AssignmentIndex } from "../lib/board";
import { describeError } from "../lib/errors";
import { rebuildSchedule, type RebuildResult } from "../lib/generation";
import { readCommandResult, unreachableResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { restoreDraftSnapshot } from "../lib/scheduleEditor";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import { historySummary, type SavedEdit } from "../schedule/editSentence";
import {
  useAssignmentEdits,
  type EditFeedback,
} from "../schedule/useAssignmentEdits";
import { usePlanData } from "../schedule/usePlanData";
import { useWorkspaceOperation } from "../schedule/useWorkspaceOperation";

/** What a click asked of a shift. One click can lock many. */
interface AskedLock {
  locked: boolean;
  click: number;
}
type Locks = ReadonlyMap<string, AskedLock>;
const noLocks: Locks = new Map();
/** The click of an undo. The others start at 1. */
const takingBack = 0;
/** One saved step, with the click behind it. */
interface Step {
  click: number;
  /** The shift it locked or unlocked. Null for a rebuild. */
  shift: string | null;
  /** True when the step locked the shift, false when it unlocked it. */
  locked: boolean;
}
const noIds: ReadonlySet<string> = new Set();
const nothing = () => undefined;

/** The plan as it will be once the waiting clicks are saved. People whose
 * shifts stay the same keep their rows. */
function withLocks(roster: AssignmentIndex, wanted: Locks): AssignmentIndex {
  const differs = (row: Assignment) =>
    (wanted.get(row.id) ?? row).locked !== row.locked;
  const draw = (rows: readonly Assignment[]) =>
    rows.some(differs)
      ? rows.map((row) =>
          differs(row) ? { ...row, locked: !row.locked } : row,
        )
      : rows;
  return {
    ...roster,
    rows: draw(roster.rows),
    openRows: draw(roster.openRows),
    byPerson: new Map(
      [...roster.byPerson].map(([id, rows]) => [id, draw(rows)]),
    ),
  };
}

/** A saved draft on screen: which shifts are locked, and rebuilding the rest. */
export function useDraftPlan(
  scheduleId: string | null,
  /** Gets each rebuild, and null once the last one is undone. */
  onRebuilt: (result: RebuildResult | null) => void,
) {
  const plan = usePlanData(scheduleId, nothing, nothing);
  const { detail } = plan;
  const operation = useWorkspaceOperation(scheduleId ?? "", "");
  const [feedback, setFeedback] = useState<EditFeedback | null>(null);
  // Locking says what it did on the board. Other steps say it in the panel.
  const [spelledOut, setSpelledOut] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuilt, setRebuilt] = useState<RebuildResult | null>(null);
  // Clicks show at once and are saved one after another behind them.
  const [asked, setAsked] = useState(noLocks);
  // Undo here takes back the last click whole, and not what was changed before
  // this page.
  const [done, setDone] = useState<readonly Step[]>([]);
  const clicks = useRef(0);
  const [seen, setSeen] = useState(scheduleId);
  if (seen !== scheduleId) {
    setSeen(scheduleId);
    setFeedback(null);
    setRebuilt(null);
    setAsked(noLocks);
    setDone([]);
  }
  // A failed save takes back the clicks that still waited behind it.
  const wanted = feedback?.failed ? noLocks : asked;
  const lastClick = done.at(-1)?.click;
  const lastSteps = done.filter(({ click }) => click === lastClick);
  const steps = lastSteps.length;
  const history = detail?.history;
  const undo =
    history && steps > 0 && steps <= history.undo_count ? history.undo : null;
  // The history keeps a limited number of steps. One click can lock more
  // shifts than that, and then Undo unlocks them.
  const beyond = history !== undefined && steps > 1 && !undo;

  /** Draws the saves of one click together. It can lock hundreds of shifts. */
  function saved(edits: readonly SavedEdit[]) {
    plan.applyEdits(
      edits.map(({ command, outcome }) => ({
        expectedRevision: command.request.expected_schedule_revision,
        data: outcome,
      })),
    );
    const rows = edits.map(({ outcome }) => outcome.assignment);
    const replayed = edits[0]?.command.kind === "replay";
    const click = (rows[0] && asked.get(rows[0].id)?.click) ?? takingBack;
    setSpelledOut(replayed || click === takingBack);
    if (replayed) {
      if (undo?.action === "rebuild") {
        setRebuilt(null);
        onRebuilt(null);
      }
      setDone((now) => now.slice(0, -edits.length));
    } else if (click === takingBack) {
      // The steps before that click have left the history.
      setDone([]);
    } else {
      const made = rows.map(({ id, locked }) => ({ click, shift: id, locked }));
      setDone((now) => [...now, ...made]);
    }
    setAsked((now) => {
      const left = new Map(now);
      for (const { id, locked } of rows)
        if (left.get(id)?.locked === locked) left.delete(id);
      return left.size === now.size ? now : left;
    });
  }
  const edits = useAssignmentEdits({
    plan: detail,
    runOperation: operation.run,
    setFeedback,
    onSaved: (command, data) => {
      if (command.kind !== "add") saved([{ command, outcome: data }]);
    },
    onChanged: nothing,
    onApplied: nothing,
    onChainSaved: saved,
    onRemoved: nothing,
    onAdvance: () => Promise.resolve(),
    onOutdated: plan.reload,
  });

  const rows = detail?.roster.rows;
  const waiting = useMemo(
    () =>
      rows?.filter(
        (row) => (wanted.get(row.id) ?? row).locked !== row.locked,
      ) ?? [],
    [rows, wanted],
  );
  const roster = useMemo(() => {
    if (!detail) return null;
    return waiting.length ? withLocks(detail.roster, wanted) : detail.roster;
  }, [detail, waiting, wanted]);

  const saveWaiting = useEffectEvent(() => {
    const clickOf = (row: Assignment) => wanted.get(row.id)?.click ?? 0;
    const next = Math.min(...waiting.map(clickOf));
    const together = waiting.filter((row) => clickOf(row) === next);
    edits.batchEdit(together, together[0]?.locked ? "unlock" : "lock");
  });
  const canSave = !operation.busy && !plan.loading && waiting.length > 0;
  useEffect(() => {
    if (canSave) saveWaiting();
  }, [canSave, waiting]);

  function setLocks(shifts: readonly Assignment[], locked: boolean) {
    const startOver = feedback?.failed;
    if (startOver) setFeedback(null);
    const click = (clicks.current += 1);
    setAsked((now) => {
      const next = new Map(startOver ? noLocks : now);
      for (const shift of shifts) next.set(shift.id, { locked, click });
      return next;
    });
  }

  function rebuild() {
    if (!detail || waiting.length > 0 || plan.loading) return;
    const { id, revision } = detail.schedule;
    void operation.run(async (isCurrent) => {
      setFeedback(null);
      setAsked(noLocks);
      setRebuilding(true);
      const failed = (message: string, stale: boolean) =>
        setFeedback({ message, stale, failed: true });
      try {
        const result = await rebuildSchedule({
          schedule_id: id,
          expected_schedule_revision: revision,
        });
        // Also when the page was left meanwhile, for the Schedule page.
        if (result.status === "success" || result.status === "no_change")
          onRebuilt(result.data);
        if (!isCurrent()) return;
        switch (result.status) {
          case "success":
          case "no_change":
            setRebuilt(result.data);
            if (result.status === "success") {
              const click = (clicks.current += 1);
              setDone((now) => [...now, { click, shift: null, locked: false }]);
              plan.reload();
              if (result.warnings?.length) {
                const message = result.warnings.map((w) => w.message).join(" ");
                setFeedback({ message, stale: false, failed: false });
                setSpelledOut(true);
              }
            }
            return;
          case "stale_revision":
          case "blocked":
          case "validation_error":
          case "failure":
            failed(
              describeError(result.error),
              result.status === "stale_revision",
            );
            return;
          case "canceled":
          case "requires_confirmation":
          case "requires_overwrite":
            failed("Reload this schedule before rebuilding it.", true);
            return;
          default:
            unreachableResult(result);
        }
      } catch (error) {
        if (isCurrent()) failed(errorText(error), true);
      } finally {
        setRebuilding(false);
      }
    });
  }

  // Until the rebuilt shifts are read, the board shows the ones before them.
  const reading =
    rebuilt !== null &&
    detail !== null &&
    detail.schedule.revision < rebuilt.schedule.revision;
  const changed = useMemo(
    () =>
      rebuilt?.changes.length && !reading
        ? new Set(rebuilt.changes.map((change) => change.assignment_id))
        : noIds,
    [rebuilt, reading],
  );
  /** Takes back the last click. The board shows that at once, too. */
  function takeBack() {
    setFeedback(null);
    // Invert the exact lock direction saved by that click (supports both Lock all and Unlock all).
    setAsked(
      steps > 1
        ? new Map(
            lastSteps.flatMap(({ shift, locked }) =>
              shift ? [[shift, { locked: !locked, click: takingBack }]] : [],
            ),
          )
        : noLocks,
    );
    // Without it, the shifts to re-lock or unlock are saved like any other click.
    if (undo) edits.undoSteps(steps);
  }

  /** Restores a saved scenario snapshot by applying its exact assignment diffs. */
  function restoreSnapshot(
    label: string,
    assignmentsById: ReadonlyMap<string, string | null>,
  ) {
    if (!detail || waiting.length > 0 || plan.loading) return;
    void operation.run(async (isCurrent) => {
      setFeedback(null);
      setAsked(noLocks);
      setRebuilding(true);
      try {
        const changes = detail.roster.rows.flatMap((row) => {
          const wanted = assignmentsById.get(row.id);
          return wanted === undefined || wanted === row.assigned_employee_id
            ? []
            : [[row.id, wanted] as const];
        });
        if (!changes.length) return;
        const result = await restoreDraftSnapshot({
          schedule_id: detail.schedule.id,
          expected_schedule_revision: detail.schedule.revision,
          assignments: Object.fromEntries(changes),
        });
        const { applied, skipped, history } = readCommandResult(result);
        if (!isCurrent()) return;
        if (applied) {
          const click = ++clicks.current;
          setDone((now) =>
            history.undo ? [...now, { click, shift: null, locked: false }] : [],
          );
          setRebuilt(null);
          onRebuilt(null);
          plan.reload();
        }
        setSpelledOut(true);
        setFeedback({
          message: [
            applied
              ? `Restored ${label}. ${plural(applied, "shift")} updated.`
              : "No shifts changed.",
            skipped
              ? `${plural(skipped, "shift")} blocked by current rules.`
              : "",
            history.unavailable ? "Undo is unavailable." : "",
          ]
            .filter(Boolean)
            .join(" "),
          stale: false,
          failed: false,
        });
      } catch (err) {
        if (isCurrent())
          setFeedback({
            message: `Could not finish restoring ${label}: ${errorText(err)}`,
            stale: true,
            failed: true,
          });
      } finally {
        setRebuilding(false);
      }
    });
  }

  /** Something is being saved, and each save changes the draft's revision. */
  const writing = operation.busy || waiting.length > 0;
  return {
    detail,
    /** The shifts with the waiting clicks already drawn. */
    roster,
    loading: plan.loading,
    error: plan.error,
    reload: () => {
      setFeedback(null);
      setAsked(noLocks);
      plan.reload();
    },
    /** Clicks that still have to be saved. */
    saving: waiting.length > 0,
    writing,
    /** Something is being saved or read, so its result must be waited for. */
    busy: writing || plan.loading,
    rebuilding,
    feedback,
    /** What the last step did or left to know, to show in the panel. */
    note: spelledOut && feedback && !feedback.failed ? feedback.message : null,
    rebuilt,
    /** The shifts of the last rebuild are still being read. */
    reading,
    changed,
    toggle: (shift: Assignment) => setLocks([shift], !shift.locked),
    lockAll: (shifts: readonly Assignment[]) => setLocks(shifts, true),
    unlockAll: (shifts: readonly Assignment[]) => setLocks(shifts, false),
    rebuild,
    restoreSnapshot,
    canUndo: undo !== null || beyond,
    /** What Undo takes back. Only locking or unlocking can save several steps at once. */
    undoes:
      steps > 1
        ? `${steps} shifts were ${lastSteps[0]?.locked ? "locked" : "unlocked"}`
        : undo?.summary
          ? historySummary(undo.summary)
          : undefined,
    takeBack,
  };
}
export type DraftPlan = ReturnType<typeof useDraftPlan>;
