import { onAppEvent } from "../lib/appEvents";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { announce } from "../lib/announce";
import { readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { plural } from "../lib/text";
import {
  countFindings,
  listAcceptedFindings,
  removeAcceptedFindings,
  saveAcceptedFindings,
  settledFindings,
  validateSchedule,
  type AcceptedFinding,
  type AcceptedFindings,
  type Finding,
  type ValidationResult,
} from "../lib/validation";

/** Plans larger than this are checked only on request. */
const AUTO_CHECK_LIMIT = 5000;

export type IssuesStatus = "idle" | "checking" | "done" | "failed";

const noneAccepted: AcceptedFindings = new Map();
const byFinding = (rows: readonly AcceptedFinding[]): AcceptedFindings =>
  new Map(rows.map((row) => [row.finding_id, row]));

/** Accepting a schedule's warnings, the same from the panel and the review. */
export interface AcceptWarnings {
  readonly accepted: AcceptedFindings;
  /** The last accept, undo or load failed. */
  readonly acceptError: string;
  readonly isAccepting: boolean;
  /** Both resolve to whether they were saved. */
  readonly accept: (
    findings: readonly Finding[],
    note: string,
  ) => Promise<boolean>;
  readonly undoAccept: (findings: readonly Finding[]) => Promise<boolean>;
}

/**
 * The plan's validation findings under current rules. Checking never changes
 * saved data. The result is checked once the plan loads and again shortly
 * after a change that can affect findings. Very large plans are checked
 * only when asked. The warnings the manager accepted are read with each check.
 */
export function useIssues(
  scheduleId: string,
  ready: boolean,
  rowCount: number,
  /** The plan is read again, and its check follows by itself. */
  isReloading: boolean,
) {
  const [result, setResult] = useState<ValidationResult | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  const timer = useRef(0);
  const checkedOnce = useRef(false);
  const auto = rowCount <= AUTO_CHECK_LIMIT;
  const [accepted, setAccepted] = useState(noneAccepted);
  const [acceptError, setAcceptError] = useState("");
  const [isAccepting, setIsAccepting] = useState(false);
  /** Counts saved changes, so an older list never replaces a newer one. */
  const acceptChanges = useRef(0);
  const accepting = useRef(false);
  function run() {
    setRunning(true);
    setError("");
    setResult(null);
    return check();
  }
  const readAccepted = () =>
    listAcceptedFindings(scheduleId)
      .then(readCommandResult)
      .catch((e: unknown) => errorText(e));
  /** Shows the list read by `readAccepted`, or why it could not be read. */
  function showAccepted(rows: readonly AcceptedFinding[] | string) {
    if (typeof rows === "string")
      setAcceptError(
        `The warnings you accepted earlier could not be read. ${rows}`,
      );
    else {
      setAccepted(byFinding(rows));
      setAcceptError("");
    }
  }
  async function check() {
    window.clearTimeout(timer.current);
    const serial = ++request.current;
    const changes = acceptChanges.current;
    try {
      // Read together, so the counts never show an accepted warning as open.
      const [value, rows] = await Promise.all([
        validateSchedule(scheduleId).then(readCommandResult),
        readAccepted(),
      ]);
      if (request.current === serial) {
        if (acceptChanges.current === changes) showAccepted(rows);
        setResult(value);
        setCheckedAt(new Date());
        return value;
      }
    } catch (e) {
      if (request.current === serial) setError(errorText(e));
    } finally {
      if (request.current === serial) setRunning(false);
    }
  }
  const rerun = useEffectEvent(() => {
    // A refresh can take longer than the debounce. Until it finishes,
    // the placeholder row count cannot tell us whether to auto-check.
    if (!ready) {
      checkedOnce.current = false;
      return;
    }
    if (auto) void run();
  });
  function clear() {
    request.current += 1;
    window.clearTimeout(timer.current);
    setRunning(false);
    setResult(null);
    setCheckedAt(null);
    setError("");
  }
  // A saved change anywhere can change findings: the shown result is dropped
  // at once and checked again after changes settle.
  useEffect(() => {
    const unsubscribe = onAppEvent("data-changed", ({ keepFindings }) => {
      if (keepFindings) return;
      clear();
      timer.current = window.setTimeout(rerun, 500);
    });
    return () => {
      unsubscribe();
      checkedOnce.current = false;
      window.clearTimeout(timer.current);
      request.current += 1;
    };
  }, []);
  // Ordinary saves are debounced above. An explicit reload after a stale
  // revision must check the newly loaded rows even without a local save.
  const firstCheck = useEffectEvent(() => {
    if (checkedOnce.current) return;
    checkedOnce.current = true;
    // Until the first result arrives, ready automatic plans already show
    // "checking". Only explicit reruns need to clear previous findings.
    if (auto) {
      void check();
      return;
    }
    // Without a check, the kept notes still show.
    const serial = request.current;
    const changes = acceptChanges.current;
    void readAccepted().then((rows) => {
      if (request.current === serial && acceptChanges.current === changes)
        showAccepted(rows);
    });
  });
  useEffect(() => {
    if (ready) firstCheck();
  }, [ready]);
  const change = useCallback(
    async (
      save: () => Promise<(current: AcceptedFindings) => AcceptedFindings>,
      done: string,
    ) => {
      // One at a time: a second press while saving does nothing.
      if (accepting.current) return false;
      accepting.current = true;
      setIsAccepting(true);
      setAcceptError("");
      try {
        const update = await save();
        acceptChanges.current += 1;
        setAccepted(update);
        announce(done);
        return true;
      } catch (e) {
        setAcceptError(errorText(e));
        return false;
      } finally {
        accepting.current = false;
        setIsAccepting(false);
      }
    },
    [],
  );
  const accept = useCallback(
    (findings: readonly Finding[], note: string) =>
      change(
        async () => {
          const rows = readCommandResult(
            await saveAcceptedFindings(
              scheduleId,
              findings,
              note.trim() || null,
            ),
          );
          return (current) => new Map([...current, ...byFinding(rows)]);
        },
        `Accepted ${plural(findings.length, "warning")}.`,
      ),
    [change, scheduleId],
  );
  const undoAccept = useCallback(
    (findings: readonly Finding[]) =>
      change(
        async () => {
          const ids = findings.map(({ id }) => id);
          readCommandResult(await removeAcceptedFindings(scheduleId, ids));
          return (current) => {
            const next = new Map(current);
            for (const id of ids) next.delete(id);
            return next;
          };
        },
        `${plural(findings.length, "warning")} open again.`,
      ),
    [change, scheduleId],
  );
  const shown = result?.schedule_id === scheduleId ? result : null;
  const settled = useMemo(
    () => settledFindings(shown, accepted),
    [shown, accepted],
  );
  const counts = useMemo(
    () => (shown ? countFindings(shown, settled) : null),
    [shown, settled],
  );
  const accepts = useMemo<AcceptWarnings>(
    () => ({ accepted, acceptError, isAccepting, accept, undoAccept }),
    [accepted, acceptError, isAccepting, accept, undoAccept],
  );
  const status: IssuesStatus = running
    ? "checking"
    : error
      ? "failed"
      : shown
        ? "done"
        : auto && (ready || isReloading)
          ? "checking"
          : "idle";
  return {
    result: shown,
    /** Ids of findings that need nothing more, for `indexAssignmentIssues`. */
    settled,
    /** What is left to do. Null until a check has finished. */
    counts,
    accepts,
    checkedAt,
    status,
    error,
    run,
    reset() {
      checkedOnce.current = false;
      clear();
    },
    /** Shows a result that was checked elsewhere, for example by Finalize. */
    seed: (value: ValidationResult) => {
      if (value.schedule_id !== scheduleId) return;
      window.clearTimeout(timer.current);
      request.current += 1;
      setRunning(false);
      setError("");
      setResult(value);
      setCheckedAt(new Date());
    },
  };
}

export type Issues = ReturnType<typeof useIssues>;
