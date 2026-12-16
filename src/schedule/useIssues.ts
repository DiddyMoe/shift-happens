import { onAppEvent } from "../lib/appEvents";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { validateSchedule, type ValidationResult } from "../lib/validation";

/** Plans larger than this are checked only on request. */
const AUTO_CHECK_LIMIT = 5000;

export type IssuesStatus = "idle" | "checking" | "done" | "failed";

/**
 * The plan's validation findings under current rules. Checking never changes
 * saved data. The result is checked once the plan loads and again shortly
 * after a change that can affect findings. Very large plans are checked
 * only when asked.
 */
export function useIssues(
  scheduleId: string,
  ready: boolean,
  rowCount: number,
) {
  const [result, setResult] = useState<ValidationResult | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  const timer = useRef(0);
  const checkedOnce = useRef(false);
  const auto = rowCount <= AUTO_CHECK_LIMIT;
  function run() {
    setRunning(true);
    setError("");
    setResult(null);
    return check();
  }
  async function check() {
    window.clearTimeout(timer.current);
    const serial = ++request.current;
    try {
      const value = readCommandResult(await validateSchedule(scheduleId));
      if (request.current === serial) {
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
    if (auto) void check();
  });
  useEffect(() => {
    if (ready) firstCheck();
  }, [ready]);
  const shown = result?.schedule_id === scheduleId ? result : null;
  const status: IssuesStatus = running
    ? "checking"
    : error
      ? "failed"
      : shown
        ? "done"
        : auto && ready
          ? "checking"
          : "idle";
  return {
    result: shown,
    checkedAt,
    status,
    error,
    auto,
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
