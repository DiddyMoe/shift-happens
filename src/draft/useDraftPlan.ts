import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { AssignmentIndex } from "../lib/board";
import { describeError } from "../lib/errors";
import { rebuildSchedule, type RebuildResult } from "../lib/generation";
import { unreachableResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import type { EditorOutcome } from "../lib/scheduleEditor";
import type { Assignment } from "../lib/schedules";
import {
  useAssignmentEdits,
  type EditFeedback,
  type RowEditCommand,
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
export function useDraftPlan(scheduleId: string | null) {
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
  // The click behind every saved step. Undo here takes back the last click
  // whole, and not what was changed before this page.
  const [done, setDone] = useState<readonly number[]>([]);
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
  let steps = 0;
  while (steps < done.length && done.at(-1 - steps) === done.at(-1)) steps += 1;
  // The history keeps a limited number of steps.
  const undo =
    detail && steps > 0 && steps <= detail.history.undo_count
      ? detail.history.undo
      : null;

  function saved(command: RowEditCommand, data: EditorOutcome) {
    plan.applyEdit(command.request.expected_schedule_revision, data);
    setSpelledOut(command.kind === "replay");
    if (command.kind === "replay") {
      if (undo?.action === "rebuild") setRebuilt(null);
      setDone((now) => now.slice(0, -1));
      return;
    }
    const { id, locked } = data.assignment;
    const click = asked.get(id)?.click ?? 0;
    setDone((now) => [...now, click]);
    setAsked((now) => {
      if (now.get(id)?.locked !== locked) return now;
      const left = new Map(now);
      left.delete(id);
      return left;
    });
  }
  const edits = useAssignmentEdits({
    plan: detail,
    runOperation: operation.run,
    setFeedback,
    onSaved: (command, data) => {
      if (command.kind !== "add") saved(command, data);
    },
    onChanged: nothing,
    onApplied: saved,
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
        if (!isCurrent()) return;
        switch (result.status) {
          case "success":
          case "no_change":
            setRebuilt(result.data);
            if (result.status === "success") {
              const click = (clicks.current += 1);
              setDone((now) => [...now, click]);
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
    /** Something is being saved, so its result must be waited for. */
    busy: operation.busy || plan.loading || waiting.length > 0,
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
    rebuild,
    undo,
    /** What Undo takes back. Only locking can save several steps at once. */
    undoes: steps > 1 ? `${steps} shifts were locked` : undo?.summary,
    takeBack: () => {
      setAsked(noLocks);
      edits.undoSteps(steps);
    },
  };
}
export type DraftPlan = ReturnType<typeof useDraftPlan>;
